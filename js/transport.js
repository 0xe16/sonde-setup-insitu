// Transports deliver bytes to/from the node. Each exposes: connect(), disconnect(), write(str), onData(cb), onDisconnect(cb), label.

const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const BLE_SERVICES = [0xffe0, NUS, 0xfff0, 0xffe5];
const isStd = u => /^0000(18[0-9a-f]{2})-0000-1000-8000-00805f9b34fb$/.test(u);

export const bleSupport = () => {
  if (typeof navigator === 'undefined' || !navigator.bluetooth) return { ok: false, why: 'NO_WEB_BLUETOOTH' };
  if (!window.isSecureContext) return { ok: false, why: 'INSECURE' };
  return { ok: true };
};
export const serialSupport = () => typeof navigator !== 'undefined' && !!navigator.serial;

// Devices picked in the chooser during this page visit, by Bluetooth name (= DevEUI). Reconnecting to one of them
// works without showing the list again (confirmed on the SDI-12 bench); the list is the fallback.
const known = new Map();
export const WRITE_TIMEOUT_MS = 5000;           // a Bluetooth write that has not finished by then never will
export const CONNECT_TRIES = 3;
export const CONNECT_GAP_MS = 3000;

export class BleTransport {
  // bluetooth: navigator.bluetooth, or the pretend device in tests. timeScale shortens the waits in tests.
  constructor({ bluetooth = typeof navigator !== 'undefined' ? navigator.bluetooth : null, timeScale = 1 } = {}) {
    this.kind = 'ble'; this.bt = bluetooth; this.k = timeScale; this._data = () => {}; this._disc = () => {};
  }
  onData(cb) { this._data = cb; }
  onDisconnect(cb) { this._disc = cb; }
  get label() { return this.dev?.name || 'Bluetooth device'; }

  // devEui: all or part of the node ID (its Bluetooth name). The browser list can only filter on the start of a
  // name, so: the full ID or its first characters narrow the list; any other part (e.g. the last 4 characters)
  // shows every node and the chosen one is checked against it.
  async connect({ devEui, onStatus = () => {}, onLog = () => {} } = {}) {
    const want = devEui ? devEui.toUpperCase() : '';
    const full = /^[0-9A-F]{16}$/.test(want);
    const remembered = [...known.keys()].filter(n => want && n.includes(want));
    let dev = remembered.length === 1 ? known.get(remembered[0]) : null, server = null;
    if (dev) {
      onStatus('reconnect');
      server = await this._gatt(dev, onLog).catch(e => { onLog('Could not reconnect directly (' + e.message + '), showing the device list'); return null; });
    }
    if (!server) {
      onStatus('chooser');
      const filters = full ? [{ name: want }, { namePrefix: want.slice(0, 10) }] : want.startsWith('A84') ? [{ namePrefix: want }] : [{ namePrefix: 'A840' }];
      dev = await this.bt.requestDevice({ filters, optionalServices: BLE_SERVICES });
      if (want && !(dev.name || '').toUpperCase().includes(want))
        throw Object.assign(new Error('The chosen node (' + dev.name + ') does not match ' + want), { code: 'WRONG_NODE' });
      onStatus('gatt');
      server = await this._gatt(dev, onLog);
    }
    this.dev = dev;
    if (dev.name) known.set(dev.name.toUpperCase(), dev);
    this._onGone = () => { this._unhook(); this._disc(); };
    dev.addEventListener('gattserverdisconnected', this._onGone);
    const cand = [];
    for (const s of await server.getPrimaryServices()) for (const c of await s.getCharacteristics()) cand.push({ s, c });
    const nus = cand.filter(x => x.s.uuid === NUS);
    const pool = nus.length ? nus : cand.filter(x => !isStd(x.s.uuid));
    this.w = this.n = null;
    for (const { c } of pool) {
      if (!this.w && (c.properties.write || c.properties.writeWithoutResponse)) this.w = c;
      if (!this.n && (c.properties.notify || c.properties.indicate)) this.n = c;
    }
    if (!this.w || !this.n) { this._unhook(); dev.gatt.disconnect(); throw Object.assign(new Error('No serial characteristic on this device'), { code: 'NO_CHAR' }); }
    // Exactly one listener per connection; removed again on disconnect (a second one would double every line).
    this._onValue = e => { const v = e.target.value; this._data(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))); };
    this.n.addEventListener('characteristicvaluechanged', this._onValue);
    await this.n.startNotifications();
    this.gatt = cand.map(x => x.s.uuid + ' / ' + x.c.uuid);
    await new Promise(r => setTimeout(r, 400 * this.k));          // let the node's serial bridge settle before the first write
  }
  // GATT connect, tried 3 times 3 s apart (the first attempt often fails, notably on Windows).
  async _gatt(dev, onLog) {
    let lastErr;
    for (let attempt = 1; attempt <= CONNECT_TRIES; attempt++) {
      try { return await dev.gatt.connect(); }
      catch (e) {
        lastErr = e; onLog('Bluetooth link attempt ' + attempt + ' failed (' + e.message + ')' + (attempt < CONNECT_TRIES ? ', retrying in 3 s' : ''));
        if (attempt < CONNECT_TRIES) await new Promise(r => setTimeout(r, CONNECT_GAP_MS * this.k));
      }
    }
    throw lastErr;
  }
  _unhook() {
    this.n?.removeEventListener('characteristicvaluechanged', this._onValue);
    this.dev?.removeEventListener('gattserverdisconnected', this._onGone);
  }
  // 20-byte writes. Each must finish within 5 s, or the link is treated as stalled.
  async write(str) {
    const data = new TextEncoder().encode(str);
    for (let i = 0; i < data.length; i += 20) {
      const c = data.slice(i, i + 20);
      const op = this.w.properties.write ? (this.w.writeValueWithResponse ? this.w.writeValueWithResponse(c) : this.w.writeValue(c)) : this.w.writeValueWithoutResponse(c);
      let t;
      const limit = new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('Bluetooth write did not finish in 5 s'), { code: 'WRITE_TIMEOUT' })), WRITE_TIMEOUT_MS * this.k); });
      try { await Promise.race([op, limit]); } finally { clearTimeout(t); }
    }
  }
  async disconnect() {
    const d = this.dev; if (!d) return;
    try { await this.n?.stopNotifications(); } catch {}
    if (d.gatt.connected) d.gatt.disconnect();            // fires gattserverdisconnected -> _onGone
    else this._unhook();
  }
}
export const forgetDevices = () => known.clear();       // tests

// USB-TTL cable (Web Serial). Dragino consoles run at 9600 8N1. Connect GND/TX/RX only, never VCC.
export class SerialTransport {
  constructor(baudRate = 9600) { this.kind = 'serial'; this.baud = baudRate; this._data = () => {}; this._disc = () => {}; }
  onData(cb) { this._data = cb; }
  onDisconnect(cb) { this._disc = cb; }
  get label() { return 'USB serial'; }
  async connect() {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baud });
    this.writer = this.port.writable.getWriter();
    this.reading = (async () => {
      try {
        this.reader = this.port.readable.getReader();
        for (;;) { const { value, done } = await this.reader.read(); if (done) break; if (value) this._data(value); }
      } catch { /* port closed */ } finally { this._disc(); }
    })();
  }
  async write(str) { await this.writer.write(new TextEncoder().encode(str)); }
  async disconnect() {
    try { await this.reader?.cancel(); } catch {}
    try { this.writer?.releaseLock(); await this.port?.close(); } catch {}
  }
}

// In-memory node + sonde for practice and testing.
export class SimTransport {
  constructor(sim) { this.kind = 'sim'; this.sim = sim; this._data = () => {}; this._disc = () => {}; this.buf = ''; }
  onData(cb) { this._data = cb; }
  onDisconnect(cb) { this._disc = cb; }
  get label() { return this.sim.devEui + ' (practice)'; }
  async connect() { await new Promise(r => setTimeout(r, this.sim.speed * 600)); this.sim.out = s => this._data(s); this.sim.hangup = () => this.disconnect(); this.connected = true; }
  async write(str) {
    this.buf += str; let i;
    while ((i = this.buf.search(/\r?\n/)) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i).replace(/^\r?\n/, '');
      this.sim.input(line);
    }
  }
  async disconnect() { this.connected = false; this.sim.out = () => {}; setTimeout(() => this._disc(), 0); }
}
