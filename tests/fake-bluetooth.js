// Pretend Web Bluetooth device for tests: a stand-in for navigator.bluetooth that talks to a simulated node,
// so the real BleTransport code runs (device chooser, GATT connect, FFE0/FFE1, 20-byte writes, notifications).
// Works in Node (node:test) and in the browser (installed by the Playwright suite).
//
// Quirks, all off by default:
//   failConnects: n   the first n GATT connects throw (Windows often fails the first one)
//   stallWrite:  true  the next write never completes (the app must give up after 5 s)
//   notifyChunk: 20   bytes per notification (the node sends at most 20)
const FFE0 = '0000ffe0-0000-1000-8000-00805f9b34fb', FFE1 = '0000ffe1-0000-1000-8000-00805f9b34fb';

class FakeCharacteristic extends EventTarget {
  constructor(dev) {
    super();
    this.dev = dev; this.uuid = FFE1; this.value = null; this.notifying = false; this.writes = [];
    this.properties = { read: false, write: true, writeWithoutResponse: true, notify: true, indicate: false };
  }
  async startNotifications() { this.notifying = true; return this; }
  async stopNotifications() { this.notifying = false; return this; }
  async writeValueWithResponse(chunk) { return this._write(chunk); }
  async writeValueWithoutResponse(chunk) { return this._write(chunk); }
  async writeValue(chunk) { return this._write(chunk); }
  _write(chunk) {
    const bytes = new Uint8Array(chunk.buffer ? chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) : chunk);
    if (!this.dev.gatt.connected) return Promise.reject(Object.assign(new Error('GATT Server is disconnected.'), { name: 'NetworkError' }));
    if (bytes.length > 20) return Promise.reject(new Error('Fake node: write of ' + bytes.length + ' bytes (max 20)'));
    if (this.dev.opts.stallWrite) { this.dev.opts.stallWrite = false; return new Promise(() => {}); }
    this.writes.push(bytes.length);
    this.dev.fromApp(bytes);
    return new Promise(r => setTimeout(r, 1));
  }
  notify(bytes) {
    if (!this.notifying) return;
    const n = this.dev.opts.notifyChunk || 20;
    for (let i = 0; i < bytes.length; i += n) {
      const part = bytes.slice(i, i + n);
      this.value = new DataView(part.buffer, part.byteOffset, part.byteLength);
      this.dispatchEvent(new Event('characteristicvaluechanged'));
    }
  }
}

class FakeService {
  constructor(dev) { this.uuid = FFE0; this.ch = new FakeCharacteristic(dev); }
  async getCharacteristics() { return [this.ch]; }
  async getCharacteristic() { return this.ch; }
}

class FakeGatt {
  constructor(dev) { this.dev = dev; this.connected = false; this.connects = 0; }
  async connect() {
    this.connects++;
    await new Promise(r => setTimeout(r, 5));
    if (this.dev.opts.failConnects > 0) { this.dev.opts.failConnects--; throw Object.assign(new Error('Connection attempt failed.'), { name: 'NetworkError' }); }
    if (!this.dev.inRange) throw Object.assign(new Error('Bluetooth device is no longer in range.'), { name: 'NetworkError' });
    this.connected = true;
    this.dev.attach();
    return this;
  }
  disconnect() { if (!this.connected) return; this.connected = false; this.dev.detach(); this.dev.dispatchEvent(new Event('gattserverdisconnected')); }
  async getPrimaryServices() { if (!this.connected) throw new Error('not connected'); return [this.dev.service]; }
  async getPrimaryService() { return this.dev.service; }
}

export class FakeDevice extends EventTarget {
  constructor(sim, opts = {}) {
    super();
    this.sim = sim; this.opts = opts; this.name = sim.devEui; this.id = 'fake-' + sim.devEui; this.inRange = true;
    this.gatt = new FakeGatt(this); this.service = new FakeService(this);
    this.buf = '';
  }
  get ch() { return this.service.ch; }
  attach() {
    this.sim.out = s => { if (this.gatt.connected) this.ch.notify(new TextEncoder().encode(s)); };
    this.sim.hangup = () => this.gatt.disconnect();          // the node drops the link (button press, wrong PIN)
  }
  detach() { this.sim.out = () => {}; this.buf = ''; }
  fromApp(bytes) {
    this.buf += new TextDecoder().decode(bytes);
    let i;
    while ((i = this.buf.search(/\r?\n/)) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i).replace(/^\r?\n/, '');
      this.sim.input(line);
    }
  }
  // Test helper: the radio link drops without the node noticing.
  dropLink() { this.gatt.disconnect(); }
}

export class FakeBluetooth {
  // nodes: SimNode instances that are "advertising". opts apply to every device.
  constructor(nodes = [], opts = {}) {
    this.devices = nodes.map(n => new FakeDevice(n, { ...opts }));
    this.chooserShown = 0; this.pick = null;
  }
  async getAvailability() { return true; }
  async getDevices() { return this.devices.filter(d => d.remembered); }
  // The browser's device chooser: picks the first device matching a filter (or the one set in `pick`).
  async requestDevice({ filters = [] } = {}) {
    this.chooserShown++;
    await new Promise(r => setTimeout(r, 5));
    const match = d => !filters.length || filters.some(f => (f.name && d.name === f.name) || (f.namePrefix && d.name.startsWith(f.namePrefix)));
    const dev = (this.pick && this.devices.find(d => d.name === this.pick)) || this.devices.find(match);
    if (!dev) throw Object.assign(new Error('User cancelled the requestDevice() chooser.'), { name: 'NotFoundError' });
    dev.remembered = true;
    return dev;
  }
}
