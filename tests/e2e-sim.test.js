// End-to-end against the simulated node + sonde: the same calls the UI makes during onboarding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { plcAddress } from '../js/sonde.js';
const R = pids => pids.map(p => plcAddress(p) + 1);   // Aqua TROLL 500 parameter IDs -> register numbers
import { SimNode } from '../js/simulator.js';
import { SimTransport } from '../js/transport.js';
import { Session } from '../js/session.js';
import { Workflow } from '../js/workflow.js';
import { buildLayout, inferConfigured } from '../js/planner.js';
import { thingsBoardDecoder, sampleTtnMessage } from '../js/decoder.js';

async function rig(opts = {}) {
  const sim = new SimNode({ speed: 0, ...opts });
  const t = new SimTransport(sim); await t.connect();
  const s = new Session(t);
  const notes = [];
  const wf = new Workflow(s, { timeScale: 0, note: n => notes.push(n) });
  return { sim, s, wf, notes };
}

test('wrong password is reported as WRONG_PIN', async () => {
  const { s } = await rig();
  assert.equal((await s.login('000000')).code, 'WRONG_PIN');
});

test('full onboarding: login, identify, scan, program, test reading, decode', async () => {
  const { sim, s, wf, notes } = await rig();
  const login = await s.login('123456');
  assert.ok(login.ok); assert.match(login.version, /v1\.3\.2/);
  const node = await wf.nodeInfo();
  assert.equal(node.devEui, 'A840410000000000'); assert.equal(node.batteryV, null);   // no AT+BAT on this firmware assert.equal(node.cfg.PARITY, '0');

  await wf.ensureSerial();
  assert.equal(sim.cfg.PARITY, '2'); assert.equal(sim.cfg.BAUDR, '19200');
  await wf.powerOn();
  assert.equal(sim.cfg['5VT'], '65535');

  const info = await wf.sondeInfo();
  assert.equal(info.deviceId, 33); assert.equal(info.modelId, 'aqua-troll-500'); assert.equal(info.how, 'device-id');
  assert.equal(info.serial, 2416837); assert.equal(info.firmware, '1.54'); assert.equal(info.fwOk, true); assert.equal(info.blockLayout, 'plc7');

  const items = await wf.scan({ withSerials: true });
  assert.equal(items.length, 15);
  const temp = items.find(i => i.id === 1);
  assert.ok(Math.abs(temp.value - 19.47) < 1e-3); assert.equal(temp.unit, '°C'); assert.equal(temp.sensorSerial, 600001);
  assert.equal(items.find(i => i.id === 20).qualityCode, 179);
  const turb = items.find(i => i.id === 25);         // warming up (status 4): read a second time after the wait
  assert.equal(turb.rechecked, true); assert.ok(notes.some(n => /warming up/.test(n)));
  assert.ok(!items.find(i => i.id === 1).rechecked);

  const desired = { readings: R([1, 10, 17, 32]), intervalMin: 15, warmupMs: 8000 };
  const { plan, results } = await wf.program(desired);
  assert.ok(results.every(r => r.status !== 'failed'));
  assert.equal(sim.cfg['5VT'], '8000');            // production value replaces the bench "always on"
  assert.equal(wf.powerRestore, null);
  assert.equal(sim.cfg.TDC, '900000'); assert.equal(sim.cfg.ADR, '0'); assert.equal(sim.cfg.DR, '1');
  assert.deepEqual(inferConfigured(Object.fromEntries(sim.cfgLines().map(l => l.slice(3).split(/=(.*)/s).slice(0, 2)))).params, [1, 10, 17, 32]);

  const layout = buildLayout(desired);
  assert.deepEqual(plan.layout, layout);
  const tr = await wf.testRead(layout, 8000);
  assert.ok(tr.ok, 'missing: ' + tr.missing);
  assert.ok(Math.abs(tr.decoded.temperature - 19.47) < 1e-3); assert.equal(tr.decoded.ph, 7.8); assert.equal(tr.decoded.external_voltage, 12.029);
  const tb = new Function('payload', 'metadata', thingsBoardDecoder(layout))([...Buffer.from(sampleTtnMessage(node.devEui, tr.payload))], {});
  assert.equal(tb.telemetry.values.ph, 7.8);

  // Running the same plan again changes nothing.
  const again = await wf.program(desired);
  // Second run: node settings are kept; the slots are always erased and rewritten, and the power time re-applied.
  assert.deepEqual(again.plan.steps.filter(s => s.action === 'change' && !/^(CMDEAR|COMMAND|DATACUT|CMDDL)/.test(s.key)).map(s => s.key), ['5VT']);
  assert.ok(again.results.every(r => r.status !== 'failed'));
  assert.ok(Array.isArray(notes));
});

test('garbled replies trigger the serial auto-fix', async () => {
  const { sim, s, wf, notes } = await rig();
  await s.login('123456');
  sim.cfg['5VT'] = '65535';                         // powered, but node still on 9600 / no parity
  const info = await wf.sondeInfo();
  assert.equal(info.deviceId, 33);
  assert.ok(notes.some(n => /re-applying/.test(n)));
});

test('dead sonde power ends in NO_REPLY after the power auto-fix', async () => {
  const { s, wf, notes } = await rig({ fault: 'no_power' });
  await s.login('123456'); await wf.ensureSerial();
  await assert.rejects(wf.sondeInfo(), e => e.code === 'NO_REPLY');
  assert.ok(notes.some(n => /making sure the sonde is powered/.test(n)));
  assert.ok(await wf.powerRestoreNow());
});

test('too-short warm-up is caught by the test reading', async () => {
  const { sim, s, wf } = await rig({ bootMs: 9000 });
  await s.login('123456'); await wf.ensureSerial();
  const desired = { readings: R([1]), warmupMs: 3000 };
  await wf.program(desired);
  const tr = await wf.testRead(buildLayout(desired), 3000);
  assert.equal(tr.ok, false); assert.deepEqual(tr.missing, ['Temperature']);
  sim.cfg['5VT'] = '10000';
  assert.ok((await wf.testRead(buildLayout(desired), 10000)).ok);
});

test('reset clears all slots', async () => {
  const { sim, s, wf } = await rig();
  await s.login('123456'); await wf.program({ readings: R([1, 17]) });
  assert.ok(Object.keys(sim.slots).length > 0);
  await wf.reset();
  assert.equal(Object.keys(sim.slots).length, 0); assert.equal(sim.cfg['5VT'], '0');
});

test('slot erase falls back to hex slot numbers on firmware that wants them', async () => {
  const { sim, s, wf, notes } = await rig({ cmdear: 'hex' });
  await s.login('123456');
  sim.slots[12] = { COMMAND: '01 03 15 4A 00 02,1', DATACUT: '9,2,4~7' };   // leftover from an old setup
  const { results } = await wf.program({ readings: R([1]) });
  const erase = results.find(r => r.key === 'CMDEAR');
  assert.equal(erase.status, 'sent'); assert.equal(erase.sent, 'AT+CMDEAR=1,F');
  assert.equal(sim.slots[12], undefined);
  assert.ok(notes.some(n => /trying AT\+CMDEAR=1,F/.test(n)));
});

test('a node that rejects slot erase is not programmed (never write onto unknown state)', async () => {
  const { sim, s, wf } = await rig({ cmdear: 'none' });
  await s.login('123456'); await wf.ensureSerial();
  sim.slots[9] = { COMMAND: '01 03 15 4A 00 02,1', DATACUT: '9,2,4~7', CMDDL: '2000' };
  await assert.rejects(wf.program({ readings: R([1, 17]), warmupMs: 8000 }), e => e.code === 'SLOTS_NOT_CLEARED');
  assert.equal(sim.slots[1]?.COMMAND, undefined, 'nothing was written');
  assert.ok(sim.slots[9]);
});

for (const lockReply of ['message', 'silent']) {
  test('console that re-locks after inactivity is unlocked automatically (' + lockReply + ')', { timeout: 90000 }, async () => {
    const { sim, s, wf } = await rig({ lockAfterMs: 2000, lockReply });
    await s.login('123456');
    sim.slots[9] = { COMMAND: '01 03 15 4A 00 02,1' };      // leftover, so the erase step must run
    await new Promise(r => setTimeout(r, 2200));            // idle long enough for the console to lock
    const { results } = await wf.program({ readings: R([1, 17]) });
    assert.ok(results.every(r => r.status !== 'failed'));
    assert.equal(results.find(r => r.key === 'CMDEAR').status, 'sent');
    assert.equal(sim.cfg.PARITY, '2');
    await new Promise(r => setTimeout(r, 2200));
    assert.equal((await wf.sondeInfo()).deviceId, 33);        // Modbus reads recover too
  });
}

test('12 readings use slots A-D and the off-line value is written to the sonde', async () => {
  const { sim, s, wf } = await rig();
  await s.login('123456'); await wf.ensureSerial();
  const desired = { readings: R([1, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 21]), warmupMs: 8000 };
  const { results } = await wf.program(desired);
  assert.ok(results.every(r => r.status !== 'failed'), JSON.stringify(results.filter(r => r.status === 'failed')));
  assert.ok(sim.slots[13]?.COMMAND);                                         // AT+COMMANDD landed in slot 13
  const off = results.filter(r => r.sonde);
  assert.equal(off.length, 12); assert.ok(off.every(r => r.status === 'verified'));
  const tr = await wf.testRead(buildLayout(desired), 8000);
  assert.ok(tr.ok, 'missing ' + tr.missing); assert.equal(tr.decoded.do_saturation, 0);
  const again = await wf.program(desired);
  assert.ok(again.plan.steps.filter(x => x.sonde).every(x => x.action === 'keep'));   // read back, not rewritten
});

test('a sensor that reports the off-line value is flagged, not counted as a failed reading', async () => {
  const { sim, s, wf } = await rig();
  await s.login('123456'); await wf.ensureSerial();
  sim.offlineIds = [20];                                                     // dissolved oxygen sensor fault
  const desired = { readings: R([1, 17, 20]), warmupMs: 8000, withQuality: false };   // byte positions below assume no status codes
  await wf.program(desired);
  const tr = await wf.testRead(buildLayout(desired), 8000);
  assert.equal(tr.ok, true); assert.deepEqual(tr.missing, []);
  assert.deepEqual(tr.offline.map(o => o.id), [20]);
  assert.equal(tr.decoded.do_concentration_offline, true); assert.equal(tr.decoded.do_concentration, undefined);
  assert.deepEqual(tr.payload.slice(12, 16), [0xC6, 0x1C, 0x3C, 0x00]);    // -9999.0, as seen on the real sonde
});




test('first message lost after connecting: password is re-sent, not reported as wrong', async () => {
  const { s } = await rig({ dropFirstInput: true });
  const sent = []; s.on(e => { if (e.type === 'tx') sent.push(e.text); });
  const r = await s.login('123456');
  assert.equal(r.ok, true);
  assert.deepEqual(sent.slice(0, 2), ['password "123456"', 'password "123456"']);   // no AT probe while still locked
});

test('wrong password is still reported as wrong (not retried into a false success)', async () => {
  const { s } = await rig({ dropFirstInput: true });
  assert.equal((await s.login('000000')).code, 'WRONG_PIN');
});

test('a node that hangs up on a wrong password fails the login', async () => {
  const { sim, s } = await rig({ hangUpOnWrongPin: true });
  let dropped = false; sim.hangup = (orig => () => { dropped = true; orig?.(); })(sim.hangup);
  const r = await s.login('000000');
  assert.equal(r.ok, false); assert.equal(dropped, true);       // app.connect turns this into LOGIN_DROPPED
});
