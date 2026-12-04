// Multi-model support: register database, model identification, block layouts, and full set-up per scheme.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MODELS, getModel, modelsForDeviceId, detectLayout, plcReading, findReading, GENERIC_PLC } from '../js/sonde.js';
import { buildLayout, inferConfigured, desiredSettings } from '../js/planner.js';
import { SimNode } from '../js/simulator.js';
import { SimTransport } from '../js/transport.js';
import { Session } from '../js/session.js';
import { Workflow } from '../js/workflow.js';
import { ttnFormatter } from '../js/decoder.js';
import { estimatePower } from '../js/power.js';
import { chooseDataRate } from '../js/planner.js';

const APP = fileURLToPath(new URL('..', import.meta.url));

async function rig(opts) {
  const sim = new SimNode({ speed: 0, ...opts });
  const t = new SimTransport(sim); await t.connect();
  const s = new Session(t), notes = [];
  const wf = new Workflow(s, { timeScale: 0, note: n => notes.push(n) });
  await s.login('123456'); await wf.ensureSerial(); await wf.powerOn();
  return { sim, s, wf, notes };
}
const uidsFor = (modelId, keys) => keys.map(k => getModel(modelId).readings.find(r => r.key === k).uid);

// ---------------------------------------------------------------- register database
test('js/registry-data.js is generated from the XML and up to date', () => {
  const r = spawnSync('python3', ['-I', 'tools/build_registry.py', '--check'], { cwd: APP, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('every model in the XML is present; Modbus-capable ones have readings', () => {
  assert.equal(MODELS.length, 19);
  for (const m of MODELS) {
    if (m.protocol === 'none') { assert.equal(m.supported, false); continue; }
    assert.ok(m.readings.length > 0, m.id);
    assert.equal(new Set(m.readings.map(r => r.key)).size, m.readings.length, m.id + ': reading names must be unique');
    for (const r of m.readings) assert.equal(r.address, r.uid - 1);
  }
});

test('Aqua TROLL 400: the same parameter from three sensors gets three names', () => {
  const t = getModel('aqua-troll-400').readings.filter(r => r.pid === 1).map(r => r.key);
  assert.deepEqual(t, ['temperature_rdo', 'temperature_conductivity', 'temperature_level']);
});

test('Aqua TROLL 500 corrections over the XML are applied and sourced', () => {
  const m = getModel('aqua-troll-500');
  assert.deepEqual(m.deviceIds, [33, 34]); assert.equal(m.minFirmware, '1.01');
  assert.match(m.deviceIdSource, /33 = non-vented/);
  assert.deepEqual(modelsForDeviceId(33).map(x => x.id), ['aqua-troll-500']);
  assert.deepEqual(modelsForDeviceId(2).map(x => x.id).sort(), ['aqua-troll-200', 'level-troll-700']);   // documented clash
});

test('every supported model has a power figure; unpublished ones are marked as estimates', () => {
  for (const m of MODELS.filter(x => x.supported)) {
    assert.ok(m.power && m.power.typW > 0, m.id);
    assert.ok(m.power.source.length > 10, m.id);
  }
  assert.equal(getModel('level-troll-500').power.estimate, true);
  assert.equal(getModel('rdo-pro-x').power.estimate, false);
  const L = buildLayout({ model: 'rdo-pro-x', readings: [38], blockLayout: 'native8' });
  const e = estimatePower(L, chooseDataRate(L.totalBytes), { intervalMin: 60, warmupMs: 8000 });
  assert.ok(Math.abs(e.typ.sondeW - 0.144) < 1e-9); assert.ok(Math.abs(e.max.sondeW - 0.6) < 1e-9);   // 6 mA @ 24 V, 50 mA @ 12 V
});

test('block layout detection rule (database: block-layouts/detection-rule)', () => {
  const block = (pidAt2, qAt4) => [0x41, 0xB4, 0, 0, pidAt2 >> 8, pidAt2 & 255, 0, 17, qAt4 >> 8, qAt4 & 255, 0, 0, 0, 0, 0, 0];
  assert.equal(detectLayout(block(2, 0), [2]), 'native8');          // parameter id at +2, quality at +4
  assert.equal(detectLayout(block(0, 2), [2]), 'plc7');             // quality at +2, parameter id at +4
  assert.equal(detectLayout(block(1, 1), [1]), 'both');             // undecidable from this block
  assert.equal(detectLayout(block(9, 9), [2]), null);
  assert.equal(detectLayout(block(4, 0), [3, 4, 5]), 'native8');   // level slot set to depth to water
});

test('PLC sondes: parameters reported by the bitmap but missing from a model table still get a block', () => {
  const r = plcReading(38);
  assert.equal(r.address, 5450 + 37 * 7);
  assert.equal(findReading(getModel('aqua-troll-500'), r.uid).pid, 38);
  assert.equal(findReading(getModel('level-troll-500'), r.uid), null);
});

test('status codes are only offered where value and quality are adjacent (plc7)', () => {
  assert.equal(buildLayout({ model: 'level-troll-500', readings: [38], withQuality: true, blockLayout: 'native8' }).withQuality, false);
  assert.equal(buildLayout({ model: 'level-troll-500', readings: [38], withQuality: true, blockLayout: 'plc7' }).withQuality, true);
});

test('node configuration is traced back to the right model', () => {
  const map = {}; desiredSettings({ model: 'aqua-troll-400', readings: [46, 1538], blockLayout: 'native8' }).settings.filter(s => !s.sonde).forEach(s => map[s.key] = s.value);
  const inf = inferConfigured(map, 'aqua-troll-400');
  assert.deepEqual(inf.readings, [46, 1538]);
  assert.equal(inferConfigured(map).model, 'aqua-troll-400');      // 1538 only exists on the Aqua TROLL 400
});

// ---------------------------------------------------------------- identification and full set-up, per scheme
test('Level TROLL 500 (native-fixed, native8): identify, scan, program, test reading', async () => {
  const { sim, wf } = await rig({ model: 'level-troll-500', layout: 'native8' });
  const info = await wf.sondeInfo();
  assert.equal(info.modelId, 'level-troll-500'); assert.equal(info.how, 'device-id');
  const items = await wf.scan();
  assert.deepEqual(items.map(i => i.key), ['pressure', 'temperature', 'depth']);
  assert.ok(items.every(i => !i.error && i.layout === 'native8'));
  assert.equal(items[0].unit, 'PSI');
  const desired = { model: 'level-troll-500', readings: [38, 46, 54], blockLayout: 'native8', warmupMs: 8000 };
  const { results } = await wf.program(desired);
  assert.ok(results.every(r => r.status !== 'failed'));
  assert.ok(results.filter(r => r.sonde).every(r => r.status === 'verified'));          // off-line value at +5
  const tr = await wf.testRead(buildLayout(desired), 8000);
  assert.ok(tr.ok); assert.equal(tr.decoded.pressure, 14.9); assert.equal(tr.decoded.depth, 1.25);
  const ttn = new Function(ttnFormatter(buildLayout(desired)) + '\nreturn decodeUplink;')();
  assert.deepEqual(ttn({ fPort: 2, bytes: tr.payload }).data, tr.decoded);
  assert.equal(sim.model.id, 'level-troll-500');
});

test('Level TROLL 500 wired as plc7 (the other documented layout) is detected and remembered', async () => {
  const { wf } = await rig({ model: 'level-troll-500', layout: 'plc7' });
  await wf.sondeInfo();
  const items = await wf.scan();
  assert.ok(items.every(i => i.layout === 'plc7' && i.quality.ok));
  assert.equal(wf.layoutFor(getModel('level-troll-500')), 'plc7');
});

test('device ID 2 (documented clash): Aqua TROLL 200 and Level TROLL 700 are told apart by their registers', async () => {
  const a = await rig({ model: 'aqua-troll-200', deviceId: 2 });
  const ia = await a.wf.sondeInfo();
  assert.equal(ia.modelId, 'aqua-troll-200'); assert.equal(ia.how, 'device-id+registers');
  const b = await rig({ model: 'level-troll-700', deviceId: 2 });
  assert.equal((await b.wf.sondeInfo()).modelId, 'level-troll-700');
});

test('Aqua TROLL 400 (sensor map): readings from several sensors, unique names in the message', async () => {
  const { wf } = await rig({ model: 'aqua-troll-400' });
  assert.equal((await wf.sondeInfo()).modelId, 'aqua-troll-400');
  const items = await wf.scan();
  assert.equal(items.length, 17); assert.ok(items.every(i => !i.error));
  const readings = uidsFor('aqua-troll-400', ['do_concentration', 'temperature_rdo', 'conductivity_specific', 'ph', 'temperature_level']);
  const desired = { model: 'aqua-troll-400', readings, blockLayout: 'native8', warmupMs: 8000 };
  await wf.program(desired);
  const tr = await wf.testRead(buildLayout(desired), 8000);
  assert.ok(tr.ok, 'missing ' + tr.missing);
  assert.deepEqual(Object.keys(tr.decoded).filter(k => !['BatV', 'payload_version'].includes(k)),
    ['do_concentration', 'temperature_rdo', 'conductivity_specific', 'temperature_level', 'ph']);           // register order
});

test('unknown device ID: a PLC sonde falls back to the shared 500-800 map', async () => {
  const { wf } = await rig({ model: 'aqua-troll-800', deviceId: 999 });
  const info = await wf.sondeInfo();
  assert.equal(info.modelId, GENERIC_PLC.id); assert.equal(info.how, 'plc-probe');
  assert.ok((await wf.scan()).length >= 10);
});

test('unknown device ID on a native instrument: identified by probing its register blocks', async () => {
  const { wf } = await rig({ model: 'aqua-troll-100', deviceId: 999 });
  const info = await wf.sondeInfo();
  assert.equal(info.how, 'register-probe'); assert.equal(info.modelId, 'aqua-troll-100');
});

test('a register that a model does not actually have is reported, not guessed', async () => {
  const { sim, wf } = await rig({ model: 'level-troll-500' });
  sim.values = { 2: [14.9, 17, 0], 1: [19, 1, 0] }; sim._blocks = null;   // no depth block
  await wf.sondeInfo();
  const items = await wf.scan();
  assert.equal(items.find(i => i.key === 'depth').error !== undefined, true);
  assert.equal(items.filter(i => !i.error).length, 2);
});

test('the user can override the model', async () => {
  const { wf } = await rig({ model: 'rdo-pro-x' });
  const info = await wf.sondeInfo({ modelOverride: 'rdo-titan' });
  assert.equal(info.modelId, 'rdo-titan'); assert.equal(info.how, 'override');
});

test('unsupported models are listed with the reason', () => {
  for (const id of ['troll-9500', 'rugged-troll-100', 'level-troll-300']) {
    const m = getModel(id); assert.equal(m.supported, false); assert.ok(m.note.length > 20);
  }
});

test('a reading that gets no answer in time is "unknown", not "not on this instrument"', async () => {
  const { SimNode } = await import('../js/simulator.js');
  const { SimTransport } = await import('../js/transport.js');
  const { Session } = await import('../js/session.js');
  const { Workflow } = await import('../js/workflow.js');
  const { getModel } = await import('../js/sonde.js');
  const sim = new SimNode({ speed: 0, model: 'level-troll-500' });
  const m = getModel('level-troll-500');
  sim.silentAddrs = [m.readings[1].address];
  const t = new SimTransport(sim); await t.connect();
  const s = new Session(t, { timeScale: 0.05 }); const wf = new Workflow(s, { timeScale: 0 });
  await s.login('123456'); await wf.ensureSerial(); await wf.powerOn();
  const items = await wf.scan({ modelId: 'level-troll-500' });
  const it = items.find(i => i.uid === m.readings[1].uid);
  assert.equal(it.noAnswer, true); assert.ok(!it.absent);
  // Identification: a timeout neither counts for nor against a model.
  sim.silentAddrs = m.readings.slice(0, 4).map(r => r.address);
  assert.equal(await wf.bestMatch([m], {}), null);
});
