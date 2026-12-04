import test from 'node:test';
import assert from 'node:assert/strict';
import { plcAddress } from '../js/sonde.js';
const R = pids => pids.map(p => plcAddress(p) + 1);   // Aqua TROLL 500 parameter IDs -> register numbers
import { crc16, withCrc, crcOk, f32, floatBytes, findReadReply, hexTokens } from '../js/modbus.js';
import { decodeDiscovery, encodeDiscovery, getModel, findReading, readingAt } from '../js/sonde.js';
import { buildLayout, chooseDataRate, plan, parseCfg, inferConfigured, versionAtLeast, desiredSettings } from '../js/planner.js';
import { decodePayload, thingsBoardDecoder, ttnFormatter, chirpstackCodec, sampleTtnMessage } from '../js/decoder.js';
import { parseSticker } from '../js/sticker.js';
import { findPayload } from '../js/workflow.js';

test('CRC-16/MODBUS matches the known frame', () => {
  // 01 03 00 00 00 0A -> C5 CD (standard reference vector)
  assert.deepEqual(crc16([1, 3, 0, 0, 0, 0x0A]), [0xC5, 0xCD]);
  assert.ok(crcOk(withCrc([1, 3, 4, 0x41, 0xB4, 0, 0])));
});

test('float decode handles the bench vector and failed reads', () => {
  assert.equal(f32([0x41, 0xB4, 0, 0]), 22.5);
  assert.ok(Number.isNaN(f32([0xFF, 0xFF, 0xFF, 0xFF])));
  assert.ok(Math.abs(f32(floatBytes(-189.1)) + 189.1) < 1e-4);
});

test('reply is found inside node chatter', () => {
  const b = hexTokens('at+cfgdev=01 03 15 4a 00 02,1 RETURN DATA: 01 03 04 41 B4 00 00 E5 6A');
  assert.deepEqual(findReadReply(b, 1, 2).data, [0x41, 0xB4, 0, 0]);
});

test('discovery bitmap round-trips and parameter addresses match the manual', () => {
  const ids = [1, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 21, 25, 30, 32];
  assert.deepEqual(decodeDiscovery(encodeDiscovery(ids)), ids);
  const m = getModel('aqua-troll-500');
  assert.equal(findReading(m, 5451).address, 5450); assert.equal(findReading(m, 5619).address, 5618); assert.equal(findReading(m, 5668).address, 5667);
  assert.equal(readingAt(m, 5583).pid, 20); assert.equal(readingAt(m, 5584), null);
});

test('layout reproduces the confirmed temperature config', () => {
  const L = buildLayout({ readings: R([1]) });
  assert.equal(L.slots[0].command, '01 03 15 4A 00 02'); assert.equal(L.slots[0].datacut, '9,1,1');
  assert.equal(L.slots[1].command, '01 03 15 4A 00 02'); assert.equal(L.slots[1].datacut, '9,2,4~7');
  assert.equal(L.totalBytes, 8);
  assert.deepEqual(decodePayload([0x0E, 0x82, 1, 1, 0x41, 0xB4, 0, 0], L), { BatV: 3.714, payload_version: 1, temperature: 22.5 });
});

test('data rate choice is deterministic', () => {
  assert.equal(chooseDataRate(8).adr, true);
  assert.equal(chooseDataRate(12).dr, 1);
  assert.equal(chooseDataRate(60).dr, 2);
  assert.throws(() => buildLayout({ readings: R(Array.from({ length: 15 }, (_, i) => i + 1)) }), /At most 14/);
});

test('plan keeps matching node settings, but always clears and rewrites every reading slot', () => {
  const cur = { MOD: '1', BAUDR: '19200', PARITY: '0', STOPBIT: '1', DATABIT: '8', COMMAND1: '01 03 15 4A 00 02,1' };
  const p = plan(cur, { readings: R([1, 17]) });
  const by = k => p.steps.find(s => s.key === k);
  assert.equal(by('BAUDR').action, 'keep'); assert.equal(by('PARITY').action, 'change'); assert.equal(by('COMMAND1').action, 'change');
  assert.equal(by('CMDEAR').set, 'AT+CMDEAR=1,15');                 // decimal per Dragino manual 3.3.8
  assert.equal(by('CMDEAR').action, 'change'); assert.ok(!by('CMDEAR').optional);
  assert.ok(p.steps.indexOf(by('CMDEAR')) < p.steps.indexOf(by('COMMAND1')), 'erase comes before the slots are written');
  assert.equal(by('5VT').action, 'change');                          // always re-applied
  assert.deepEqual(plan(cur, { readings: R([1, 17]) }), p);       // same input, same plan
});

test('configured parameters can be inferred back from node settings', () => {
  const { settings } = desiredSettings({ readings: R([1, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 21]), intervalMin: 15, warmupMs: 9000 });
  assert.ok(settings.some(s => s.key === 'COMMANDD') && !settings.some(s => s.key === 'COMMAND13'));   // slots 10-15 are A-F
  const map = {}; settings.filter(s => !s.sonde).forEach(s => map[s.key] = s.value);
  const inf = inferConfigured(map);
  assert.deepEqual(inf.params, [1, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 21]); assert.equal(inf.model, 'aqua-troll-500'); assert.equal(inf.wake, true); assert.equal(inf.intervalMin, 15); assert.equal(inf.warmupMs, 9000);
  assert.deepEqual(parseCfg(['AT+TDC=600000', 'junk', 'AT+5VT=?']), { TDC: '600000' });
  assert.ok(versionAtLeast('RS485-LB US915 v1.3.2', '1.3.0')); assert.ok(!versionAtLeast('v1.2.9', '1.3.0'));
});

// Run the ThingsBoard converter the way ThingsBoard does: `payload` is the TTN JSON message as bytes.
const runTb = (src, msg) => new Function('payload', 'metadata', src)([...Buffer.from(msg)], {});

test('generated ThingsBoard and TTN decoders agree with the app decoder', () => {
  const L = buildLayout({ readings: R([1, 17, 32]) });
  const bytes = [0x0E, 0x82, 1, 1, ...floatBytes(19.5), ...floatBytes(7.8), ...floatBytes(12.029)];
  const ttn = new Function(ttnFormatter(L) + '\nreturn decodeUplink;')();
  const app = decodePayload(bytes, L);
  const t = ttn({ fPort: 2, bytes }).data;
  assert.deepEqual(t, app);
  assert.equal(t.temperature, 19.5); assert.equal(t.ph, 7.8); assert.equal(t.external_voltage, 12.029); assert.equal(t.BatV, 3.714);
  const tb = runTb(thingsBoardDecoder(L), sampleTtnMessage('A840410000000000', bytes));       // raw bytes path
  assert.equal(tb.deviceName, 'sonde-000000'); assert.equal(tb.telemetry.values.ph, 7.8); assert.equal(tb.telemetry.values.rssi, -85);
  const msg = JSON.parse(sampleTtnMessage('A840410000000000', bytes)); msg.uplink_message.decoded_payload = t;  // TTN already decoded
  assert.equal(runTb(thingsBoardDecoder(L), JSON.stringify(msg)).telemetry.values.temperature, 19.5);
  const failed = [0x0E, 0x82, 1, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, ...floatBytes(-9999), ...floatBytes(1)];
  const f = ttn({ fPort: 2, bytes: failed }).data;
  assert.equal(f.temperature, undefined); assert.equal('sonde_awake' in f, false); assert.equal(f.ph_offline, true); assert.equal(f.ph, undefined);
  assert.deepEqual(decodePayload(failed, L), f);
});

test('template: editing only READINGS rebuilds a decoder for another sensor set', () => {
  const L = buildLayout({ readings: R([1, 17, 32]) });
  const generic = ttnFormatter(null).replace('var READINGS = [];', 'var READINGS = ["temperature", "ph", "external_voltage"];');
  const bytes = [0x0E, 0x82, 1, 1, ...floatBytes(19.5), ...floatBytes(7.8), ...floatBytes(12.029)];
  assert.deepEqual(new Function(generic + '\nreturn decodeUplink;')()({ fPort: 2, bytes }).data, decodePayload(bytes, L));
  const blank = new Function(ttnFormatter(null) + '\nreturn decodeUplink;')()({ fPort: 2, bytes }).data;      // empty list
  assert.deepEqual([blank.value_1, blank.value_2, blank.value_3], [19.5, 7.8, 12.029]);
  const Lq = buildLayout({ readings: R([1, 17]), withQuality: true });
  const bq = [0x0E, 0x82, 1, 1, ...floatBytes(19.5), 0, 0, ...floatBytes(7.8), 0, 3];
  assert.deepEqual(new Function(ttnFormatter(Lq) + '\nreturn decodeUplink;')()({ fPort: 2, bytes: bq }).data, decodePayload(bq, Lq));
});

test('power estimate uses the documented figures', async () => {
  const { estimatePower, airtimeMs } = await import('../js/power.js');
  assert.ok(Math.abs(airtimeMs(8, 10) - 370.7) < 1);            // 21-byte PHY payload at SF10/125 kHz
  const L = buildLayout({ readings: R([1]) }), e = estimatePower(L, chooseDataRate(L.totalBytes), { intervalMin: 60, warmupMs: 8000 });
  assert.equal(e.sondeOnS, 13); assert.equal(e.peakMaTyp, 72); assert.equal(e.overBatteryLimit, true);
  assert.ok(e.daysTyp > 900 && e.daysTyp < 1100);
});

test('sticker parsing: TR005 QR, labelled text, bare EUI', () => {
  assert.deepEqual(parseSticker('LW:D0:A000000000000102:A840410000000000:AABBCCDD'), { appEui: 'A000000000000102', devEui: 'A840410000000000' });
  const t = parseSticker('DEV EUI: A8 40 41 00 00 00 00 00\nAPP EUI: A000000000000102\nAPP KEY: 0123456789ABCDEF0123456789ABCDEF\nAT PIN: 1a2B3c');
  assert.equal(t.devEui, 'A840410000000000'); assert.equal(t.appKey, '0123456789ABCDEF0123456789ABCDEF'); assert.equal(t.pin, '1a2B3c'); assert.equal(t.appEui, 'A000000000000102');
  assert.equal(parseSticker('a840410000000000').devEui, 'A840410000000000');
});

test('payload line is extracted from sampling output', () => {
  assert.deepEqual(findPayload(['RETURN1 = NULL', 'Payload = 0E 82 01 FF 41 B4 00 00', 'OK'], 8), [0x0E, 0x82, 1, 0xFF, 0x41, 0xB4, 0, 0]);
  assert.equal(findPayload(['OK'], 8), null);
});

test('interval input is bounded and catches typos', async () => {
  const { checkInterval } = await import('../js/planner.js');
  assert.deepEqual(checkInterval('15'), { ok: true, minutes: 15 });
  assert.deepEqual(checkInterval('2', 'h'), { ok: true, minutes: 120 });
  assert.equal(checkInterval('1').ok, false); assert.equal(checkInterval('6000').ok, false); assert.equal(checkInterval('abc').ok, false);
  assert.deepEqual(checkInterval('1.5', 'h'), { ok: true, minutes: 90 });
  assert.equal(checkInterval('7.5').ok, false);
});

test('CSV export quotes safely and fills in power estimates', async () => {
  const { toCsv } = await import('../js/export.js');
  const csv = toCsv([{ devEui: 'A840410000000000', nickname: 'Pond, north "A"', readings: R([17, 1]), intervalMin: 60, warmupMs: 8000, sonde: { serial: 1 } },
    { devEui: 'X', nickname: '=HYPERLINK("x")' }]);
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith('"Pond, north ""A""",A840410000000000'));
  assert.ok(lines[1].includes('temperature; ph'));                        // decoder order = ascending parameter ID
  assert.ok(/,\d{3,4},\d{3},/.test(lines[1]));                            // battery-life days computed
  assert.ok(lines[2].startsWith('"\'=HYPERLINK'));                        // spreadsheet formula injection neutralised
  assert.ok(toCsv([{ devEui: 'Y', offlineValue: -9999 }]).includes(',-9999,'));      // plain negative numbers untouched
});


test('core files share one build number (used to detect stale browser caches)', async () => {
  const fs = await import('node:fs');
  const builds = ['app', 'session', 'workflow', 'planner', 'main'].map(f => /BUILD = (\d+);/.exec(fs.readFileSync(new URL('../js/' + f + '.js', import.meta.url), 'utf8'))?.[1]);
  assert.ok(builds.every(b => b && b === builds[0]), 'BUILD numbers differ: ' + builds.join(', '));
});

test('sticker text read from a photo: look-alike characters are corrected inside hex values', () => {
  const ocr = 'DRAGINO RS485-LB\nDEV EUI: A8 4O 41 OO OO OO OO OO\nAPP EUI : AOOOOOOOOOOOOlO2\nAPPKEY: O123456789ABCDEF O123456789ABCDEF\nPassword: 1a2B3c';
  const r = parseSticker(ocr);
  assert.equal(r.devEui, 'A840410000000000'); assert.equal(r.appEui, 'A000000000000102');
  assert.equal(r.appKey, '0123456789ABCDEF0123456789ABCDEF'); assert.equal(r.pin, '1a2B3c');
  assert.equal(parseSticker('Device EUI A840410000000000\nFREQ US915').devEui, 'A840410000000000');
  assert.equal(parseSticker('DEV EUI: A840 41D0').devEui, undefined);                      // too short: not guessed
});

test('power working table: each step follows from the one before and ends at the shown life', async () => {
  const { estimatePower, powerWorking, ASSUMPTIONS: A } = await import('../js/power.js');
  const L = buildLayout({ readings: R([1, 10, 17, 19]) }), e = estimatePower(L, chooseDataRate(L.totalBytes), { intervalMin: 20, warmupMs: 8000 });
  const t = e.typ;
  assert.ok(Math.abs(t.sondeW - getModel('aqua-troll-500').power.typW) < 1e-9);                // model's published figure (12 V x 16 mA)
  assert.ok(Math.abs(t.sondeW - 0.192) < 1e-9);
  assert.ok(Math.abs(t.battMa - t.sondeW / (A.boostEfficiency * A.batteryV) * 1000) < 1e-9);  // I_batt = P / (eta x V_batt)
  assert.ok(Math.abs(t.total - (t.sonde + t.tx + t.rx + t.sleep)) < 1e-12);
  assert.ok(Math.abs(e.daysTyp - A.batteryMah * A.usableFraction / (t.total * e.perDay)) < 1e-9);
  const rows = powerWorking(e);
  assert.equal(rows.at(-1)[2], Math.round(e.daysTyp) + ' days');
  assert.equal(rows.length, 10);
});

test('ChirpStack v4 codec decodes the same as the TTN formatter', () => {
  const L = buildLayout({ readings: R([1, 17, 20]) });
  const bytes = [0x0E, 0x82, 1, 1, ...floatBytes(19.5), ...floatBytes(7.8), ...floatBytes(-9999)];
  const cs = new Function(chirpstackCodec(L) + '\nreturn decodeUplink;')();
  const ttn = new Function(ttnFormatter(L) + '\nreturn decodeUplink;')();
  assert.deepEqual(cs({ fPort: 2, bytes, variables: {} }), ttn({ fPort: 2, bytes }));
  assert.equal(cs({ fPort: 2, bytes }).data.do_concentration_offline, true);
  assert.ok(!/\b(let|const|=>)\b/.test(chirpstackCodec(L)));                // ES5 only
});

test('config ID: same settings give the same ID; any change in the node commands gives another', async () => {
  const { desiredSettings: ds } = await import('../js/planner.js');
  const a = ds({ readings: R([1, 17]), intervalMin: 15 }).configId;
  assert.match(a, /^[0-9A-F]{8}$/);
  assert.equal(ds({ readings: R([17, 1]), intervalMin: 15 }).configId, a);
  assert.notEqual(ds({ readings: R([1, 17]), intervalMin: 20 }).configId, a);
  assert.notEqual(ds({ readings: R([1, 17, 10]), intervalMin: 15 }).configId, a);
  assert.equal(ds({ readings: R([1, 17]), intervalMin: 15, offlineValue: null }).configId, a);   // sonde-side setting, not a node command
});

test('stored record: real RS485-LB format, split lines joined, newest record that fits the layout is decoded', async () => {
  const { parseStoredRecord } = await import('../js/workflow.js');
  const L = buildLayout({ readings: R([1, 17]) });            // 2 + 1 + 1 + 2 x 4 = 12 bytes
  const lines = [
    '0001-0002 2026/11/18 14:01:25 24 0f a2 01 ff ff ff ff ff ff ff ff ff ff ff ff ff 41 a0 55 d4 c4 9d 3f 15 ',   // old setup
    '0003-0004 2026/12/03 02:22:42 12 0f 9c 01 ff 41 9b c2 8f',                                                // split by Bluetooth
    '40 f9 99 9a ',
    'junk 00 11',
    '0005-0006 2026/12/03 02:42:42 12 0f a2 01 ff 41 a0 00 00 40 f9 99 9a ', 'OK'];
  const r = parseStoredRecord(lines, L);
  assert.ok(r.found); assert.equal(r.at, '2026/12/03 02:42:42'); assert.equal(r.decoded.temperature, 20); assert.ok(Math.abs(r.decoded.ph - 7.8) < 1e-6);
  const older = parseStoredRecord(lines.slice(0, 3), L);
  assert.ok(older.found); assert.ok(Math.abs(older.decoded.temperature - 19.47) < 1e-3);
  const none = parseStoredRecord(lines.slice(0, 1), L);
  assert.equal(none.found, false); assert.deepEqual(none.newest, { at: '2026/11/18 14:01:25', len: 24 });
});

test('bench, Dec 2026: status 4 with a 0.0 value is "no reading", not a real 0; status 0 keeps its value', async () => {
  const { decodePayload } = await import('../js/decoder.js');
  const L = buildLayout({ readings: R([1, 25]), withQuality: true });
  // battery, PAYVER, wake byte, temperature 18.6 C status 0, turbidity 0.0 status 4 (as the real AT500 sent)
  const d = decodePayload([0x0f, 0xa2, 0x01, 0xff, 0x41, 0x94, 0xc4, 0xf9, 0, 0, 0, 0, 0, 0, 0, 4], L);
  assert.ok(Math.abs(d.temperature - 18.596) < 1e-3); assert.equal(d.temperature_status, 0);
  assert.equal(d.turbidity, undefined); assert.equal(d.turbidity_offline, true); assert.equal(d.turbidity_status, 4);
});

test('bench, Dec 2026: the sonde echoes the register number (address + 1) in a write reply', async () => {
  const { findWriteReply } = await import('../js/modbus.js');
  assert.deepEqual(findWriteReply([0x01, 0x10, 0x15, 0xd5, 0x00, 0x02, 0x54, 0x3c], 1, 0x15d4), { ok: true });
  assert.deepEqual(findWriteReply([0x01, 0x10, 0x15, 0xd4, 0x00, 0x02], 1, 0x15d4), { ok: true });
  assert.equal(findWriteReply([0x01, 0x10, 0x15, 0xd6, 0x00, 0x02], 1, 0x15d4), null);
});
