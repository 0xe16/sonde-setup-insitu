// The real Bluetooth code (BleTransport + Session) against the pretend Web Bluetooth device and a simulated node
// with the quirks seen on the bench. Times are scaled down (k) so the suite runs in seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeBluetooth } from './fake-bluetooth.js';
import { SimNode } from '../js/simulator.js';
import { BleTransport, forgetDevices } from '../js/transport.js';
import { Session } from '../js/session.js';

const k = 0.02;                                   // 4 s timeout -> 80 ms, 3 s retry -> 60 ms, 5 min PIN -> 6 s
const wait = ms => new Promise(r => setTimeout(r, ms));

async function rig(simOpts = {}, btOpts = {}) {
  forgetDevices();
  const sim = new SimNode({ speed: 0, echo: true, ...simOpts });
  const bt = new FakeBluetooth([sim], btOpts);
  const open = async () => {
    const t = new BleTransport({ bluetooth: bt, timeScale: k });
    const s = new Session(t, { timeScale: k });
    const log = []; s.on(e => log.push(e));
    await t.connect({ devEui: sim.devEui });
    return { t, s, log };
  };
  return { sim, bt, dev: bt.devices[0], open };
}

test('connects through the device list and logs in; every write is 20 bytes or less', async () => {
  const { dev, bt, open } = await rig();
  const { s } = await open();
  const l = await s.login('123456');
  assert.ok(l.ok); assert.match(l.version, /v1\.3\.2/);
  const r = await s.exchange('AT+CMDDL1=2000');
  assert.ok(r.ok);
  assert.equal(bt.chooserShown, 1);
  assert.ok(dev.ch.writes.every(n => n <= 20)); assert.ok(dev.ch.writes.length > 2);
});

test('GATT connect is tried 3 times', async () => {
  const { dev, open } = await rig({}, { failConnects: 2 });
  await open();
  assert.equal(dev.gatt.connects, 3); assert.ok(dev.gatt.connected);
});

test('reconnects without the device list, and with exactly one listener (no doubled lines)', async () => {
  const { bt, open } = await rig();
  const a = await open(); await a.s.login('123456'); await a.t.disconnect();
  const b = await open(); await b.s.login('123456');
  assert.equal(bt.chooserShown, 1, 'device list shown again');
  b.log.length = 0;
  await b.s.exchange('AT+DEUI=?');
  assert.equal(b.log.filter(e => e.type === 'rx' && e.text === 'A8 40 41 00 00 00 00 00').length, 1);
  assert.equal(a.log.filter(e => e.type === 'rx' && e.text === 'A8 40 41 00 00 00 00 00').length, 0, 'old session still receiving');
});

test('a Bluetooth write that never finishes is given up after 5 s, and later writes still go out', async () => {
  const { dev, open } = await rig();
  const { s } = await open(); await s.login('123456');
  dev.opts.stallWrite = true;
  const r = await s.exchange('AT+DEUI=?');
  assert.equal(r.ok, false); assert.equal(r.writeError?.code, 'WRITE_TIMEOUT');
  assert.ok((await s.exchange('AT+DEUI=?')).ok);
});

test('radio lines in the middle of a reply are ignored, and a late answer is still caught', async () => {
  const { open } = await rig({ radioEvery: 1, radioDelayMs: 150 });   // answer 150 ms late, timeout is 80 ms
  const { s, log } = await open(); await s.login('123456');
  const r = await s.exchange('AT+DEUI=?');
  assert.ok(r.ok); assert.equal(r.value, 'A8 40 41 00 00 00 00 00');
  assert.ok(log.some(e => e.type === 'radio' && /UpLinkCounter/.test(e.text)));
  assert.ok(!r.lines.some(l => /TX on freq|txDone|rxTimeout/.test(l)));
});

test('button press: link drops, node busy; reconnect and login wait it out', async () => {
  const { sim, bt, open } = await rig({ busyMs: 15000 * k });
  const a = await open(); await a.s.login('123456');
  sim.pressButton(); await wait(30);
  assert.equal(bt.devices[0].gatt.connected, false);
  const b = await open();
  const l = await b.s.login('123456');           // PIN goes unanswered while busy (console was still unlocked)
  assert.ok(l.ok, l.code);
  assert.ok((await b.s.exchange('AT+DEUI=?')).ok);
  assert.equal(sim.datalog.length, 1);            // the button press sent an uplink, which stored a record
});

test('AT_BUSY_ERROR is retried every 3 s until the node is free', async () => {
  const { sim, open } = await rig();
  const { s, log } = await open(); await s.login('123456');
  sim.busyUntil = Date.now() + 15000 * k;
  const r = await s.exchange('AT+DEUI=?');
  assert.ok(r.ok); assert.ok(log.filter(e => /busy/.test(e.text || '')).length >= 2);
});

test('PIN expiry: the password is sent again before the command, never a command to a locked console', async () => {
  const { sim, open } = await rig({ pinExpiryMs: 5 * 60000 * k });
  const { s, log } = await open(); await s.login('123456');
  await wait(5 * 60000 * k + 50);
  const r = await s.exchange('AT+DEUI=?');
  assert.ok(r.ok);
  assert.ok(!log.some(e => /Incorrect/.test(e.text || '')), 'a command was taken as a password');
  assert.equal(sim.locked, false);
});

test('already unlocked: the PIN is answered with AT_ERROR and login still succeeds', async () => {
  const { open } = await rig();
  const { s } = await open();
  assert.ok((await s.login('123456')).ok);
  const again = await s.login('123456');
  assert.ok(again.ok); assert.match(again.lines.join(' '), /AT_ERROR/);
});

test('wrong password stops after "Incorrect Password"', async () => {
  const { open } = await rig();
  const { s, log } = await open();
  assert.equal((await s.login('000000')).code, 'WRONG_PIN');
  assert.equal(log.filter(e => e.type === 'tx').length, 1);
});

test('node restart: banner noticed, password sent again automatically', async () => {
  const { sim, open } = await rig();
  const { s, log } = await open(); await s.login('123456');
  sim.restart(); await wait(20);
  assert.ok(log.some(e => /restarted/.test(e.text || '')));
  assert.ok((await s.exchange('AT+DEUI=?')).ok);
});

test('keep-alive: a quiet AT+VER=? after 20 s idle', async () => {
  const { open } = await rig();
  const { s, log } = await open(); await s.login('123456');
  s.startKeepAlive();
  await wait(20000 * k + 5000 * k + 100);
  s.stopKeepAlive();
  const ka = log.filter(e => e.type === 'tx' && e.text === 'AT+VER=?' && e.quiet);
  assert.ok(ka.length >= 1);
});

test('node ID filter: part of the ID is enough; a node that does not match is refused', async () => {
  forgetDevices();
  const a = new SimNode({ speed: 0, devEui: 'A840410000001234' }), b = new SimNode({ speed: 0, devEui: 'A840410000005678' });
  const bt = new FakeBluetooth([a, b]);
  bt.pick = 'A840410000005678';                              // the person picks the second node in the list
  const t = new BleTransport({ bluetooth: bt, timeScale: k });
  await t.connect({ devEui: '5678' });
  assert.equal(t.label, 'A840410000005678');
  await t.disconnect();
  const t2 = new BleTransport({ bluetooth: bt, timeScale: k });
  forgetDevices();
  await assert.rejects(t2.connect({ devEui: '1234' }), e => e.code === 'WRONG_NODE');
});
