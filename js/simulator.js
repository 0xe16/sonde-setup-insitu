// Simulated RS485-LB node with an In-Situ instrument attached (any model in the register database; Aqua TROLL 500
// by default). Used for practice mode and automated tests. Register blocks are built from the database, in the
// model's block layout (plc7, native8, or for "native8|plc7" models whichever `layout` says).
// Behaviour copies what was seen on real hardware: password gate, command echo, "RETURN DATA:" then a delayed
// reply for AT+CFGDEV, a sonde that ignores the first frame after sleeping, and even-parity requirement.
import { hexOf, crc16, floatBytes, u16 } from './modbus.js';
import { encodeDiscovery, DISCOVERY_ADDR, getModel, BLOCK, plcReading } from './sonde.js';

const DEFAULT_VALUES = {   // parameter id: [value, unitId, quality]  - Aqua TROLL 500 bench readings from HANDOFF.md
  1: [19.47, 1, 0], 9: [0, 65, 0], 10: [0, 65, 0], 11: [1e7, 81, 0], 12: [0, 97, 0], 13: [0, 113, 0], 14: [0.9983, 129, 0],
  17: [7.8, 145, 0], 18: [-189.1, 162, 0], 19: [233.0, 162, 0], 20: [0, 117, 179], 21: [0, 177, 179], 25: [0, 193, 4],
  30: [0, 26, 179], 32: [12.029, 163, 0],
};
// Plausible values for parameters the Aqua TROLL 500 bench set does not cover (other models).
const EXTRA_VALUES = { 2: [14.9, 17, 0], 3: [1.25, 38, 0], 4: [3.4, 38, 0], 5: [101.3, 38, 0], 16: [760.1, 22, 0], 20: [8.4, 117, 0], 21: [96.2, 177, 0], 30: [158.3, 26, 0] };

export class SimNode {
  constructor({ pin = '123456', devEui = 'A840410000000000', speed = 1, values = null, fault = null, bootMs = 3000, cmdear = 'decimal', lockAfterMs = 0, lockReply = 'message', dropFirstInput = false, hangUpOnWrongPin = false,
    model = 'aqua-troll-500', layout = 'native8', deviceId = null, firmware = 154,
    // Bench quirks (SDI-12 project bench notes, Dragino LB nodes). Off by default; tests switch them on.
    echo = false, radioEvery = 0, radioDelayMs = 0, busyMs = 15000, pinExpiryMs = 0 } = {}) {
    const m = getModel(model);
    // Default sensor set: the Aqua TROLL 500 bench set for PLC sondes; every reading in the table for other models.
    if (!values) values = m.protocol === 'plc-interface' ? DEFAULT_VALUES
      : Object.fromEntries(m.readings.map(r => [r.pid, DEFAULT_VALUES[r.pid] && DEFAULT_VALUES[r.pid][2] === 0 ? DEFAULT_VALUES[r.pid] : EXTRA_VALUES[r.pid] || [1.5, r.unit || 0, 0]]));
    Object.assign(this, { pin, devEui, speed, values, fault, bootMs, cmdear, lockAfterMs, lockReply, dropFirstInput, hangUpOnWrongPin, firmware,
      echo, radioEvery, radioDelayMs, busyMs, pinExpiryMs });
    this.busyUntil = 0; this.unlockedAt = 0; this.cmdCount = 0; this.uplinks = 0; this.datalog = [];
    this.model = m; this.layout = m.protocol === 'plc-interface' ? 'plc7' : m.layout === 'native8' ? 'native8' : layout;
    this.deviceId = deviceId ?? (m.deviceIds[0] || 0);
    this.lastInput = Date.now();
    this.locked = true; this.out = () => {};
    this.cfg = { MOD: '1', BAUDR: '9600', PARITY: '0', STOPBIT: '1', DATABIT: '8', '5VT': '0', TDC: '1200000', ADR: '1', DR: '0', DATAUP: '0', PAYVER: '1' };
    this.slots = {}; this.sondeAwakeUntil = 0; this.sondeSerial = 2416837; this.battery = 3714; this.sentinels = {};
  }
  get ms() { return this.speed; }                 // speed 0 = instant (tests)
  say(lines, delay = 30) { setTimeout(() => lines.forEach(l => this.out(l + '\r\n')), delay * this.speed); }

  input(line) {
    const cmd = line.trim(); if (!cmd) return;
    if (this.dropFirstInput) { this.dropFirstInput = false; return; }       // serial bridge not ready yet: first message lost
    const now = Date.now();
    if (this.lockAfterMs && now - this.lastInput > this.lockAfterMs) this.locked = true;   // console re-locks after inactivity
    if (this.pinExpiryMs && !this.locked && now - this.unlockedAt > this.pinExpiryMs) this.locked = true;   // PIN expires after unlock, whatever the traffic
    this.lastInput = now;
    if (now < this.busyUntil) {                     // after a button press: PIN unanswered, commands get AT_BUSY_ERROR
      if (!this.locked && cmd.toUpperCase().startsWith('AT')) this.say([...(this.echo ? [cmd] : []), 'AT_BUSY_ERROR']);
      return;
    }
    if (this.locked) {
      if (cmd === this.pin) { this.locked = false; this.unlockedAt = now; this.say(['Correct Password']); }
      else if (this.hangUpOnWrongPin) setTimeout(() => this.hangup?.(), 20);
      else if (this.lockReply === 'message') this.say(['Incorrect Password']);
      return;
    }
    this.cmdCount++;
    if (this.echo || this.radioEvery) return this.handleReal(cmd);
    this.handle(cmd);
  }

  // Real-node reply shape: echo, answer, blank line, "OK" with trailing spaces. With radioEvery = n, every n-th
  // command gets LoRaWAN radio lines between the echo and the answer, and the answer comes radioDelayMs late.
  handleReal(cmd) {
    const outer = this.say;
    const radio = this.radioEvery && this.cmdCount % this.radioEvery === 0;
    this.say = (lines, delay = 30) => {
      this.say = outer;
      const shaped = lines.map(l => /^OK$/.test(l) ? 'OK  ' : l);
      if (/^OK  $/.test(shaped.at(-1) || '')) shaped.splice(shaped.length - 1, 0, '');
      if (this.echo && !/^AT\+CFGDEV/i.test(cmd)) shaped.unshift(cmd);
      if (!radio) return outer.call(this, shaped, delay);
      const head = this.echo && !/^AT\+CFGDEV/i.test(cmd) ? [shaped.shift()] : [];
      outer.call(this, [...head, '***** UpLinkCounter= ' + (++this.uplinks) + ' *****', 'TX on freq 904300000 Hz at DR 0'], delay);
      setTimeout(() => outer.call(this, ['txDone', 'RX on freq 923300000 Hz at DR 10'], 0), this.radioDelayMs / 3);
      setTimeout(() => outer.call(this, ['rxTimeout'], 0), this.radioDelayMs * 2 / 3);
      setTimeout(() => outer.call(this, shaped, 0), this.radioDelayMs);
    };
    this.handle(cmd);
    this.say = outer;
  }

  // Short button press while connected: the node sends an uplink, drops the Bluetooth link and is busy for ~15 s.
  pressButton() {
    this.busyUntil = Date.now() + this.busyMs;
    this.storeRecord();
    setTimeout(() => this.hangup?.(), 10);
  }
  // Node restart: the bootloader banner appears and the console is locked again.
  restart() { this.locked = true; this.say(['Dragino OTA bootloader US915 v1.3'], 0); }

  handle(cmd) {
    const up = cmd.toUpperCase();
    let m;
    if (up === 'AT+VER=?' || up === 'AT+VER') return this.say(['RS485-LB US915 v1.3.2', 'OK']);
    if (up === 'AT+CFG') return this.say([...this.cfgLines(), 'OK'], 60);
    if (up === 'AT+DEUI=?') return this.say([this.devEui.match(/../g).join(' '), 'OK']);
    if (up === 'AT+BAT=?') return this.say(['AT_ERROR']);   // as on the bench node (US915 v1.3.1): no battery command; the battery comes with each reading
    if (up === 'ATZ') { this.say(['OK']); this.locked = true; return; }
    if (up === 'AT+FDR') { this.cfg = new SimNode().cfg; this.slots = {}; return this.say(['OK']); }
    if ((m = /^AT\+CMDEAR=([0-9A-F]{1,2}),([0-9A-F]{1,2})$/.exec(up))) {
      if (this.cmdear === 'none') return this.say(['AT_ERROR']);
      const dec = this.cmdear === 'decimal', base = dec ? 10 : 16;
      if ((dec && /[A-F]/.test(m[0].split('=')[1])) || (!dec && (m[1].length > 1 || m[2].length > 1))) return this.say(['AT_PARAM_ERROR']);
      for (let n = parseInt(m[1], base); n <= parseInt(m[2], base); n++) delete this.slots[n];
      return this.say(['OK']);
    }
    if ((m = /^AT\+(COMMAND|DATACUT|CMDDL)([0-9A-F]{1,2})=(.*)$/.exec(up))) {    // slots 10-15 are A-F
      if (m[2].length > 1 || m[2] === '0') return this.say(['AT_ERROR']);
      const n = parseInt(m[2], 16);
      const s = this.slots[n] ||= {};
      if (m[3] === '?') return this.say([s[m[1]] ?? '', 'OK']);
      s[m[1]] = m[3]; return this.say(['OK']);
    }
    if ((m = /^AT\+CFGDEV=([0-9A-F ]+),1$/.exec(up))) return this.cfgdev(m[1].trim().split(/\s+/).map(x => parseInt(x, 16)), cmd);
    if ((m = /^AT\+GETSENSORVALUE=([01])$/.exec(up))) return this.sample();
    if ((m = /^AT\+PLDTA=(\d+),0$/.exec(up))) return +m[1] < 10 ? this.say(['AT_PARAM_ERROR']) : this.say([...this.pldta(+m[1]), 'OK'], 100);
    if ((m = /^AT\+([A-Z0-9]+)=(.*)$/.exec(up)) && m[1] in this.cfg) {
      if (m[2] === '?') return this.say([this.cfg[m[1]], 'OK']);
      if (!/^\d+$/.test(m[2])) return this.say(['AT_PARAM_ERROR']);
      this.cfg[m[1]] = m[2]; return this.say(['OK']);
    }
    return this.say(['AT_ERROR']);
  }

  cfgLines() {
    const l = Object.entries(this.cfg).map(([k, v]) => 'AT+' + k + '=' + v);
    for (const [n, s] of Object.entries(this.slots)) for (const [k, v] of Object.entries(s)) l.push('AT+' + k + (+n).toString(16).toUpperCase() + '=' + v);
    return l;
  }
  get powered() { return this.fault !== 'no_power' && (this.cfg['5VT'] === '65535' || this._sampling); }
  get serialOk() { return this.cfg.BAUDR === '19200' && this.cfg.PARITY === '2' && this.cfg.MOD === '1'; }

  // Returns reply bytes (with CRC), null (no answer) or 'noise'.
  sonde(req, now) {
    if (!this.powered || this.fault === 'swapped_ab') return null;
    if (!this.serialOk) return 'noise';
    if (now > this.sondeAwakeUntil) { this.sondeAwakeUntil = now + 5000; return null; }   // first frame only wakes it
    this.sondeAwakeUntil = now + 5000;
    const [slave, fn] = req;
    if (slave !== 1) return null;
    const addr = u16(req, 2);
    if (this.silentAddrs?.includes(addr)) return null;            // test: this block never answers in time
    if (fn === 0x10) {
      this.sentinels[addr] = req.slice(7, 11);
      // Like the real Aqua TROLL 500: the reply echoes the register number (address + 1), not the address.
      const n = addr + 1, body = [slave, 0x10, n >> 8, n & 0xFF, req[4], req[5]];
      return [...body, ...crc16(body)];
    }
    if (fn !== 3) return [slave, fn | 0x80, 1];
    const cnt = u16(req, 4);
    const data = this.registers(addr, cnt);
    if (!data) return [slave, 0x83, 2];
    const body = [slave, 3, cnt * 2, ...data];
    return [...body, ...crc16(body)];
  }
  // Readings present on this simulated instrument (by block start address).
  get blocks() {
    if (this._blocks) return this._blocks;
    const m = this.model, b = new Map();
    const list = m.protocol === 'plc-interface' ? Object.keys(this.values).map(Number).map(pid => m.readings.find(r => r.pid === pid) || plcReading(pid))
      : m.readings.filter(r => this.values[r.pid]);
    for (const r of list) b.set(r.address, r);
    return (this._blocks = b);
  }
  // One block as 16-bit registers, in this instrument's layout.
  blockRegs(r) {
    const L = BLOCK[this.layout], [v, u, q] = this.values[r.pid];
    // Native instruments space blocks 8 registers apart, whichever layout the block uses.
    const span = this.model.protocol === 'plc-interface' ? L.regs : 8;
    const regs = new Array(span).fill(0), put2 = (i, b4) => { regs[i] = (b4[0] << 8) | b4[1]; regs[i + 1] = (b4[2] << 8) | b4[3]; };
    const sent = this.sentinels[r.address + 5] || [0, 0, 0, 0];
    const offline = this.offlineIds?.includes(r.pid);
    put2(0, offline ? sent : floatBytes(v));
    regs[L.quality] = offline ? 179 : q; regs[L.units] = u; regs[L.pid] = r.pid;
    put2(L.sentinel, sent);
    return regs;
  }
  registers(addr, cnt) {
    const m = this.model;
    if (addr === DISCOVERY_ADDR && cnt === 14) return m.protocol === 'plc-interface' ? encodeDiscovery([...this.blocks.values()].map(r => r.pid)) : null;
    if (addr === 9000 && cnt === 1) return [this.deviceId >> 8, this.deviceId & 255];
    if (addr === 9001 && cnt === 2) return [(this.sondeSerial >>> 24) & 255, (this.sondeSerial >>> 16) & 255, (this.sondeSerial >>> 8) & 255, this.sondeSerial & 255];
    if (addr === 9006 && cnt === 1) return [this.firmware >> 8, this.firmware & 255];
    for (const [start, r] of this.blocks) {
      const off = addr - start, span = m.protocol === 'plc-interface' ? BLOCK[this.layout].regs : 8;
      if (off < 0 || off >= span) continue;
      if (m.protocol === 'plc-interface' && off === 6 && cnt === 2) { const sn = 600000 + r.pid; return [0, (sn >> 16) & 255, (sn >> 8) & 255, sn & 255]; }
      const regs = this.blockRegs(r);
      if (off + cnt > span) return null;
      return regs.slice(off, off + cnt).flatMap(w => [w >> 8, w & 255]);
    }
    return null;
  }
  cfgdev(req, echo) {
    const now = Date.now();
    const reply = this.sonde(req, now);
    this.say([echo.toLowerCase(), 'RETURN DATA:'], 20);
    const d = 4600 * this.speed / 4;              // real node: ~4.6 s; practice mode runs 4x faster
    if (reply === null) return setTimeout(() => this.say(['NULL', 'OK'], 0), d);
    if (reply === 'noise') return setTimeout(() => this.say(['00 00 00 00 00 00 00 00 00', 'OK'], 0), d);
    setTimeout(() => this.say([hexOf(reply) + ' ', 'OK'], 0), d);
  }

  // AT+GETSENSORVALUE: power up, run slots in order, build the uplink payload.
  sample() {
    const warm = +this.cfg['5VT'];
    const { lines, payload } = this.buildPayload();
    this.lastPayload = payload;
    this.say([...lines, 'Payload = ' + hexOf(payload), 'OK'], 200 + warm * this.speed / 10);
  }
  buildPayload() {
    const warm = +this.cfg['5VT'];
    this._sampling = true;
    const bootOk = warm >= this.bootMs || this.cfg['5VT'] === '65535';
    if (this.cfg['5VT'] !== '65535') this.sondeAwakeUntil = 0;     // sonde was off, so it is asleep
    const payload = [(this.battery >> 8) & 0x7F, this.battery & 255, +this.cfg.PAYVER];
    const lines = [];
    const t0 = Date.now();
    for (let n = 1; n <= 15; n++) {
      const s = this.slots[n]; if (!s?.COMMAND) continue;
      const req = s.COMMAND.split(',')[0].trim().split(/\s+/).map(x => parseInt(x, 16));
      const reply = bootOk ? this.sonde(req, t0 + n * 10) : null;
      const [len, mode, pos] = (s.DATACUT || '0,1,1').split(',');
      let idx = [];
      if (mode === '1') idx = pos.split('+').map(Number); else { const [a, b] = pos.split('~').map(Number); for (let i = a; i <= (b || a); i++) idx.push(i); }
      const ok = Array.isArray(reply) && reply.length === +len;
      lines.push('CMD' + n + ' = ' + s.COMMAND, 'RETURN' + n + ' = ' + (Array.isArray(reply) ? hexOf(reply) : 'NULL'));
      for (const i of idx) payload.push(ok ? reply[i - 1] : 0xFF);
    }
    this._sampling = false;
    return { lines, payload };
  }

  // Datalog: one record per uplink, in the format a real RS485-LB v1.3.1 prints (bench, Dec 2026):
  //   0001-0002 2026/11/18 14:01:25 24 0f a2 01 ff ...   (slots, date, time, length in decimal, whole message)
  // Which records AT+PLDTA=10,0 lists (oldest or newest) is NOT confirmed: the simulator lists the newest.
  // A long line is split in two, as Bluetooth sometimes does on the real node.
  storeRecord() {
    const { payload } = this.buildPayload();
    this.datalog.push({ at: new Date(), bytes: payload.slice(0, 55) });
  }
  pldta(n) {
    const recs = this.datalog.slice(-Math.ceil(n / 2));
    const t = d => d.toISOString().slice(0, 19).replace(/-/g, '/').replace('T', ' ');
    const out = [];
    recs.forEach((r, i) => {
      const k = i * 2 + 1, line = String(k).padStart(4, '0') + '-' + String(k + 1).padStart(4, '0') + ' ' + t(r.at) + ' ' + r.bytes.length + ' ' + hexOf(r.bytes).toLowerCase() + ' ';
      if (i === 0 && line.length > 60) out.push(line.slice(0, 50), line.slice(50)); else out.push(line);
    });
    return out;
  }
}
