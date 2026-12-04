// High-level operations built from the session: identify, scan, program, test, reset.
// Every failure is thrown as OpError(code) so the UI can look the code up in diagnose.js.
// Automatic fixes are deterministic: each code has at most one fix, tried at most once.
import { sleep, checkAbort } from './session.js';
import { SERIAL, parseCfg, plan as makePlan, matches, resetPlan, sampleSeconds, desiredSettings } from './planner.js';
import * as S from './sonde.js';
import { u16, u32, f32, hexTokens, floatBytes } from './modbus.js';
import { decodePayload } from './decoder.js';
export const BUILD = 12;          // bump in session.js, workflow.js, app.js, planner.js and main.js together

const base = r => ({ uid: r.uid, id: r.pid, key: r.key, name: r.name, addr: r.address, confidence: r.confidence, note: r.note });

const WARMING_UP = 4;                 // In-Situ status code "sensor warm-up"
export const WARMUP_RECHECK_MS = 15000;

export class OpError extends Error {
  constructor(code, detail, extra = {}) { super(detail || code); this.code = code; this.detail = detail; Object.assign(this, extra); }
}

export class Workflow {
  // timeScale < 1 shortens fixed waits (practice mode); real hardware uses 1.
  constructor(session, { timeScale = 1, progress = () => {}, note = () => {}, onPowerChange = () => {} } = {}) {
    Object.assign(this, { s: session, k: timeScale, progress, note, onPowerChange });
    this.powerRestore = null;
  }
  wait(ms, signal) { return sleep(ms * this.k, signal); }

  async must(cmd, opts) {
    const r = await this.s.exchange(cmd, opts);
    if (r.blocked) throw new OpError('SET_FAILED', 'Read-only mode is on: ' + cmd);
    if (r.writeError) throw new OpError('WRITE_FAILED', cmd + ': ' + r.writeError.message);
    if (!r.lines.length) throw new OpError('NODE_SILENT', cmd);
    return r;
  }

  // ---- Node ----
  async nodeInfo({ signal } = {}) {
    this.progress('Reading node firmware and settings…');
    const ver = await this.must('AT+VER=?', { signal });
    const cfgR = await this.s.exchange('AT+CFG', { timeout: 8000, signal });
    const cfg = parseCfg(cfgR.lines);
    const deui = await this.s.exchange('AT+DEUI=?', { signal });
    const bat = await this.s.exchange('AT+BAT=?', { signal });
    const batMv = parseInt(bat.value, 10);
    return { version: ver.value, devEui: (deui.value || '').replace(/\s/g, '').toUpperCase() || null,
      batteryV: batMv > 1000 && batMv < 5000 ? batMv / 1000 : null, cfg, cfgLines: cfgR.body };
  }

  // Read the current value of every key the planner cares about (AT+CFG first, explicit queries for the rest).
  async readCurrent(desired, { signal } = {}) {
    const info = await this.nodeInfo({ signal });
    const map = { ...info.cfg };
    const wanted = desiredSettings(desired).settings;
    const missing = wanted.filter(s => !s.sonde && map[s.key] === undefined).map(s => s.key);
    let i = 0;
    for (const k of missing) {
      checkAbort(signal); this.progress('Checking current node settings…', ++i / missing.length);
      const r = await this.s.exchange('AT+' + k + '=?', { signal });
      if (r.ok) map[k] = r.value;
    }
    // Sonde-side settings (off-line value) are read over Modbus, so a second run does not rewrite them.
    const sonde = wanted.filter(s => s.sonde);
    if (sonde.length) await this.powerOn({ signal });
    i = 0;
    for (const st of sonde) {
      checkAbort(signal); this.progress('Checking sonde settings…', ++i / sonde.length);
      try { map[st.key] = String(f32(await this.sondeRead(st.addr, 2, { signal, label: st.label }))); }
      catch (e) { if (e.name === 'CancelledError') throw e; }     // unknown -> will be written
    }
    return { info, map };
  }

  async applySteps(steps, { signal, onStep = () => {} } = {}) {
    const results = [];
    const todo = steps.filter(s => s.action !== 'keep');
    let n = 0;
    for (const st of steps) {
      checkAbort(signal);
      if (st.action === 'keep') { results.push({ ...st, status: 'kept' }); onStep(results.at(-1)); continue; }
      this.progress(st.label, ++n / todo.length);
      if (st.sonde) { const res = await this.applySondeStep(st, signal); results.push(res); onStep(res); continue; }
      const opts = { signal, timeout: st.timeout || 4000 };
      let r = await this.s.exchange(st.set, opts), sent = st.set;
      if (!r.ok && !r.blocked) { this.note('Retrying ' + st.set + ' (auto-fix: retry once)'); await this.wait(500, signal); r = await this.s.exchange(st.set, opts); }
      for (const alt of st.alts || []) {                    // alternative syntax, e.g. decimal slot numbers
        if (r.ok || r.blocked) break;
        this.note(st.set + ' was not accepted, trying ' + alt);
        r = await this.s.exchange(alt, opts); sent = alt;
      }
      const reply = r.error || (r.timedOut ? 'no reply' : r.value) || 'no OK';
      if (!r.ok && st.optional) {
        this.note('Skipped optional step "' + st.label + '" (' + reply + ')');
        const res = { ...st, status: 'skipped', reply, raw: r.lines };
        results.push(res); onStep(res); continue;
      }
      if (!r.ok) {
        const res = { ...st, status: 'failed', reply };
        results.push(res); onStep(res);
        const code = r.writeError ? 'WRITE_FAILED' : st.mustClear ? 'SLOTS_NOT_CLEARED' : r.lines.length ? 'SET_FAILED' : 'NODE_SILENT';
        throw new OpError(code, sent + ' -> ' + reply, { results, raw: r.lines });
      }
      if (sent !== st.set) this.note('Accepted: ' + sent);
      if (st.get) {
        const g = await this.s.exchange(st.get, { signal });
        const ok = matches(g.value, st.expect ?? st.value);
        results.push({ ...st, status: ok ? 'verified' : 'unverified', readback: g.value });
      } else results.push({ ...st, status: 'sent', sent });
      onStep(results.at(-1));
    }
    return results;
  }

  // Write a float to a sonde register (function 16) and read it back. Sonde steps are optional: failures are skipped.
  async applySondeStep(st, signal) {
    await this.powerOn({ signal });
    let w = await this.s.writeRegs2(S.DEFAULT_SLAVE, st.addr, floatBytes(+st.value), { signal });
    if (!w.ok && w.err !== 'EXCEPTION') w = await this.s.writeRegs2(S.DEFAULT_SLAVE, st.addr, floatBytes(+st.value), { signal });
    // The read-back decides: a write reply can be lost even when the sonde took the value.
    let v = null;
    try { v = f32(await this.sondeRead(st.addr, 2, { signal, label: st.label })); } catch (e) { if (e.name === 'CancelledError') throw e; }
    if (v === +st.value) return { ...st, status: 'verified', readback: String(v) };
    if (!w.ok) {
      this.note('Skipped optional step "' + st.label + '" (' + (w.detail || 'no reply') + (v === null ? '' : '; the sonde still reads ' + v) + ')');
      return { ...st, status: 'skipped', reply: w.detail || 'no reply', raw: w.raw, readback: v === null ? undefined : String(v) };
    }
    return v === null ? { ...st, status: 'sent' } : { ...st, status: 'unverified', readback: String(v) };
  }

  async ensureSerial({ signal } = {}) {
    const steps = [];
    for (const [k, v] of Object.entries(SERIAL)) {
      const g = await this.s.exchange('AT+' + k + '=?', { signal });
      steps.push({ key: k, value: v, set: 'AT+' + k + '=' + v, get: 'AT+' + k + '=?', expect: v, label: 'Serial setting ' + k + '=' + v,
        action: g.ok && matches(g.value, v) ? 'keep' : 'change' });
    }
    return this.applySteps(steps, { signal });
  }

  // ---- Sonde power (AT+5VT=65535 keeps the booster on; always restored) ----
  async powerOn({ signal } = {}) {
    if (this.powerRestore !== null) return;
    const r = await this.must('AT+5VT=?', { signal });
    const old = /^\d+$/.test(r.value) ? r.value : '0';
    if (old === '65535') { this.note('Sonde power was already left on.'); this.powerRestore = '0'; }
    else {
      const set = await this.s.exchange('AT+5VT=65535', { signal });
      if (!set.ok) throw new OpError('SET_FAILED', 'AT+5VT=65535');
      this.powerRestore = old;
    }
    this.onPowerChange(this.powerRestore);
    this.progress('Powering the sonde through the booster (10 s start-up)…');
    for (let i = 0; i < 10; i++) { this.progress('Powering the sonde through the booster…', (i + 1) / 10); await this.wait(1000, signal); }
  }
  async powerRestoreNow(value) {
    const v = value ?? this.powerRestore; if (v === null || v === undefined) return true;
    const r = await this.s.exchange('AT+5VT=' + v);
    if (r.ok) { this.powerRestore = null; this.onPowerChange(null); }
    return r.ok;
  }

  // ---- Sonde ----
  // Read with the deterministic auto-fixes from diagnose.js (power + retry, re-apply serial settings).
  async sondeRead(addr, count, { signal, label = 'register ' + addr } = {}) {
    const fixes = new Set();
    for (;;) {
      checkAbort(signal);
      const r = await this.s.readRegs(S.DEFAULT_SLAVE, addr, count, { signal });
      if (r.data) return r.data;
      if (r.err === 'EXCEPTION') throw new OpError('EXCEPTION', label + ': ' + r.detail);
      if (r.err === 'LINE_NOISE' && !fixes.has('serial')) { fixes.add('serial'); this.note('Garbled reply: re-applying 19200 8E1 (auto-fix)'); await this.ensureSerial({ signal }); continue; }
      if (r.err === 'NO_REPLY' && !fixes.has('power')) { fixes.add('power'); this.note('No reply: making sure the sonde is powered, then retrying (auto-fix)'); await this.powerOn({ signal }); await this.wait(3000, signal); continue; }
      throw new OpError(['NODE_SILENT', 'WRITE_FAILED'].includes(r.err) ? r.err : r.err === 'BUSY' ? 'NODE_SILENT' : r.err, label + ': ' + r.detail, { raw: r.raw });
    }
  }

  // ---- Identification ----
  // Reads the common identity registers (same on every In-Situ instrument), then works out the model:
  // 1) device ID -> model(s) in the register database; 2) if several models share the ID, the one whose register
  // blocks match is chosen; 3) unknown ID: PLC discovery block -> 500-800 family, else probe the native block at 38.
  async sondeInfo({ signal, modelOverride = null } = {}) {
    this.progress('Waking the sonde and reading its identity…', 0.2);
    const deviceId = u16(await this.sondeRead(S.INFO.deviceId, 1, { signal, label: 'device ID' }));
    this.progress('Reading sonde serial number…', 0.5);
    const serial = u32(await this.sondeRead(S.INFO.serial, 2, { signal, label: 'serial number' }));
    this.progress('Reading sonde firmware…', 0.7);
    const firmware = S.firmwareText(u16(await this.sondeRead(S.INFO.firmware, 1, { signal, label: 'firmware' })));
    this.progress('Identifying the model…', 0.85);
    const id = modelOverride ? { model: S.getModel(modelOverride), how: 'override', candidates: [] } : await this.identify(deviceId, { signal });
    const m = id.model;
    if (m) this.model = m.id;
    return { deviceId, serial, firmware, modelId: m?.id || null, model: m ? m.name : 'Unknown In-Situ instrument (device ID ' + deviceId + ')',
      how: id.how, candidates: id.candidates.map(c => c.id), supported: !!m?.supported, isKnown: !!m,
      fwOk: m ? S.fwAtLeast(firmware, m.minFirmware) : true, minFirmware: m?.minFirmware || null, blockLayout: m ? this.layoutFor(m) : null };
  }

  async identify(deviceId, { signal } = {}) {
    const cands = S.modelsForDeviceId(deviceId);
    if (cands.length === 1) return { model: cands[0], how: 'device-id', candidates: cands };
    if (cands.length > 1) {
      const best = await this.bestMatch(cands, { signal });
      return { model: best, how: best ? 'device-id+registers' : 'ambiguous', candidates: cands };
    }
    // Device ID not in the database.
    const plc = await this.s.readRegs(S.DEFAULT_SLAVE, S.DISCOVERY_ADDR, S.DISCOVERY_REGS, { signal });
    if (plc.data) return { model: S.GENERIC_PLC, how: 'plc-probe', candidates: [] };
    const natives = S.supportedModels().filter(m => m.protocol !== 'plc-interface');
    const best = await this.bestMatch(natives, { signal });
    return { model: best, how: best ? 'register-probe' : 'unidentified', candidates: best ? [best] : [] };
  }

  // Score each candidate by reading its first few register blocks and checking the parameter IDs they report.
  // Read-only. Deterministic: highest score wins; ties are resolved by database order.
  async bestMatch(models, { signal } = {}) {
    const cache = new Map(), score = new Map();
    for (const m of models) {
      let n = 0;
      for (const r of m.readings.slice(0, 4)) {
        checkAbort(signal);
        if (!cache.has(r.address)) cache.set(r.address, await this.s.readRegs(S.DEFAULT_SLAVE, r.address, 8, { signal, retries: 0 }));
        const res = cache.get(r.address);
        if (res.data && S.detectLayout(res.data, S.acceptablePids(r))) n++;
        else if (res.data || (res.err === 'EXCEPTION' && m.protocol !== 'plc-interface')) n -= 1;   // a real "no": wrong block, or refused
        // No answer in time says nothing about the model: it neither counts for nor against it.
      }
      score.set(m, n);
    }
    const ranked = models.filter(m => score.get(m) > 0).sort((a, b) => score.get(b) - score.get(a));
    return ranked[0] || null;
  }

  // ---- Reading blocks ----
  // Block layout per model: PLC models are always plc7; "native8|plc7" models are detected from a real block.
  layoutFor(m) { return m.protocol === 'plc-interface' ? 'plc7' : m.layout === 'native8' ? 'native8' : (this.layouts?.[m.id] || null); }
  rememberLayout(m, layout) { (this.layouts ||= {})[m.id] = layout; }

  // Read one reading. Returns value, units, quality and the parameter ID the block itself reports.
  async readReading(m, r, { signal, withSerial = false } = {}) {
    const plc = m.protocol === 'plc-interface';
    try {
      const d = await this.sondeRead(r.address, plc ? 5 : 8, { signal, label: r.name });
      let layout = this.layoutFor(m);
      if (!plc) {
        const det = S.detectLayout(d, S.acceptablePids(r));
        if (!det) {
          const other = ((d[4] << 8) | d[5]), other2 = ((d[8] << 8) | d[9]);
          return { ...base(r), error: 'MISMATCH', absent: true, detail: 'this block reports parameter ' + other + ' or ' + other2 + ', not ' + r.pid + ' (not on this instrument?)' };
        }
        if (det !== 'both') { layout = det; if (!this.layoutFor(m)) this.rememberLayout(m, det); }
        layout ||= 'native8';                            // undecided: value and units are identical in both layouts
      }
      const L = S.BLOCK[layout];
      const value = f32(d, 0), q = u16(d, 2 * L.quality), unit = u16(d, 2 * L.units), pid = u16(d, 2 * L.pid);
      const name = pid !== r.pid && S.acceptablePids(r).includes(pid) ? S.paramName(pid) : r.name;   // e.g. level slot set to depth to water
      let sensorSerial = null;
      // Sensor serial number: block offset 6, 2 registers, read on its own after the value (Aqua TROLL 500 manual,
      // "Reading Parameters": it overlaps the off-line value and is only returned by a separate read starting there).
      if (withSerial && plc) { try { sensorSerial = u32(await this.sondeRead(r.address + 6, 2, { signal, label: 'sensor serial' })) || null; } catch (e) { if (e.name === 'CancelledError') throw e; } }
      return { ...base(r), name, reportedPid: pid, value, unit: S.unitText(unit), quality: S.qualityText(q), qualityCode: q, layout, sensorSerial };
    } catch (e) {
      if (e.name === 'CancelledError') throw e;
      // Only a Modbus exception means "not on this instrument". Anything else (no answer in time, garbled reply)
      // means "unknown": shown with a retry, never hidden.
      return { ...base(r), error: e.code, detail: e.detail, absent: e.code === 'EXCEPTION', noAnswer: e.code !== 'EXCEPTION' };
    }
  }

  // PLC interface: the 14-register discovery bitmap lists the parameters (and triggers a port rescan).
  async discover({ signal } = {}) {
    this.progress('Asking the sonde which sensors are installed…', 0.05);
    let best = null;
    try { best = await this.sondeRead(S.DISCOVERY_ADDR, S.DISCOVERY_REGS, { signal, label: 'sensor discovery' }); } catch (e) { if (e.code !== 'NO_REPLY') throw e; }
    for (let i = 0; i < 2; i++) {                      // the sonde rescans its ports after the first discovery read
      await this.wait(3000, signal);
      const r = await this.s.readRegs(S.DEFAULT_SLAVE, S.DISCOVERY_ADDR, S.DISCOVERY_REGS, { signal });
      if (r.data) { best = r.data; break; }
    }
    if (!best) throw new OpError('NO_REPLY', 'sensor discovery');
    const ids = S.decodeDiscovery(best);
    if (!ids.length) throw new OpError('NO_SENSORS');
    return ids;
  }

  // Which readings this instrument has, with a current value for each.
  // PLC: from the discovery bitmap. Native: every reading in the model's table is read; absent ones are marked.
  async scan({ signal, withSerials = false, onItem = () => {}, modelId = this.model } = {}) {
    const m = S.getModel(modelId);
    if (!m) throw new OpError('UNKNOWN_MODEL', 'model ' + modelId);
    let list;
    if (m.protocol === 'plc-interface') {
      const ids = await this.discover({ signal });
      list = ids.map(pid => m.readings.find(r => r.pid === pid) || S.plcReading(pid));
    } else list = m.readings;
    const items = [];
    for (let i = 0; i < list.length; i++) {
      this.progress('Reading ' + list[i].name + ' (' + (i + 1) + ' of ' + list.length + ')', (i + 1) / list.length);
      const it = await this.readReading(m, list[i], { signal, withSerial: withSerials });
      items.push(it); onItem(it, i, list.length);
    }
    // Sensors still warming up (status 4) get one more read after 15 s, so a slow sensor is not reported as broken.
    const warming = items.map((it, i) => [it, i]).filter(([it]) => it.qualityCode === WARMING_UP);
    if (warming.length) {
      this.note(warming.length + ' sensor(s) warming up: waiting ' + WARMUP_RECHECK_MS / 1000 + ' s, then reading them again');
      const t0 = Date.now(), tick = setInterval(() => this.progress('Some sensors are warming up. Waiting ' + WARMUP_RECHECK_MS / 1000 + ' s, then reading them again…', Math.min(0.95, (Date.now() - t0) / (WARMUP_RECHECK_MS * Math.max(this.k, 0.001)))), 500);
      try { await this.wait(WARMUP_RECHECK_MS, signal); } finally { clearInterval(tick); }
      for (const [it, i] of warming) {
        this.progress('Reading ' + it.name + ' again', 1);
        const again = await this.readReading(m, list[i], { signal, withSerial: withSerials });
        items[i] = { ...again, rechecked: true }; onItem(items[i], i, list.length);
      }
    }
    if (m.protocol !== 'plc-interface' && !items.some(it => !it.error)) {
      if (items.some(it => it.noAnswer)) throw new OpError('NO_REPLY', 'none of the ' + m.name + ' registers answered in time');
      throw new OpError('NO_SENSORS', 'none of the ' + m.name + ' registers answered as expected');
    }
    return items;
  }

  // ---- Programming ----
  async program(desired, { signal, onStep } = {}) {
    const { map } = await this.readCurrent(desired, { signal });
    const p = makePlan(map, desired);
    const results = await this.applySteps(p.steps, { signal, onStep });
    // The plan wrote the production AT+5VT, so the bench "always on" value must not be restored over it.
    if (this.powerRestore !== null) { this.powerRestore = null; this.onPowerChange(null); }
    return { plan: p, results };
  }

  // Full sampling cycle exactly as in the field: the node powers the sonde for 5VT ms, then runs every slot.
  async testRead(layout, warmupMs, { signal } = {}) {
    const secs = sampleSeconds(layout, warmupMs) + 15;
    this.progress('Taking a full test reading (about ' + (secs - 15) + ' s)…');
    const t0 = Date.now();
    const tick = setInterval(() => this.progress('Taking a full test reading…', Math.min(0.95, (Date.now() - t0) / (secs * 1000 * Math.max(this.k, 0.05)))), 500);
    try {
      const r = await this.s.exchange('AT+GETSENSORVALUE=0', { timeout: secs * 1000, signal });
      const payload = findPayload(r.lines, layout.totalBytes);
      if (!payload) throw new OpError('TEST_READ_FAILED', 'no payload line in the node output', { raw: r.lines });
      const decoded = decodePayload(payload, layout);
      // "Offline" = the sonde answered with its off-line value: the link works, that sensor has no valid reading.
      const params = layout.slots.filter(s => s.kind === 'param');
      const offline = params.filter(s => decoded[s.key + '_offline']).map(s => ({ id: s.id, name: s.name, status: decoded[s.key + '_status'] }));
      const missing = params.filter(s => decoded[s.key] === undefined && !decoded[s.key + '_offline']).map(s => s.name);
      return { payload, decoded, missing, offline, raw: r.lines, ok: missing.length === 0, extraBytes: payload.length - layout.totalBytes };
    } finally { clearInterval(tick); }
  }

  // Second check (optional): the node stores a record of every message it sends. After a button press has sent one,
  // AT+PLDTA=10,0 lists the last records. The RS485-LB output format is NOT confirmed yet, so the reply is read as a
  // stream of hex bytes per line, and the newest line that fits this layout is decoded. Records hold at most 55 bytes.
  async storedRecord(layout, { signal } = {}) {
    const r = await this.s.exchange('AT+PLDTA=10,0', { timeout: 10000, signal });
    if (!r.ok && !r.lines.length) throw new OpError('NODE_SILENT', 'AT+PLDTA=10,0');
    return { ...parseStoredRecord(r.lines, layout), raw: r.lines, accepted: r.ok };
  }

  async reset({ factory = false, signal } = {}) {
    const steps = resetPlan({ factory }).map(s => ({ ...s, action: 'change' }));
    const res = await this.applySteps(steps, { signal });
    this.powerRestore = null; this.onPowerChange(null);
    return res;
  }

  // Restore the sonde's off-line sentinel registers to the documented default 0.0 (function 16).
  // Restore the off-line value (+5 in both block layouts) to In-Situ's default 0.0 for the given readings.
  async resetSondeSentinels(readings, { signal } = {}) {
    const out = [];
    for (const r of readings) {
      checkAbort(signal);
      this.progress('Restoring ' + r.name + ' off-line value', (out.length + 1) / readings.length);
      let w = await this.s.writeRegs2(S.DEFAULT_SLAVE, r.address + 5, [0, 0, 0, 0], { signal });
      if (!w.ok && w.err !== 'EXCEPTION') w = await this.s.writeRegs2(S.DEFAULT_SLAVE, r.address + 5, [0, 0, 0, 0], { signal });
      let v = null;
      try { v = f32(await this.sondeRead(r.address + 5, 2, { signal, label: r.name + ' off-line value' })); } catch (e) { if (e.name === 'CancelledError') throw e; }
      out.push({ uid: r.uid, name: r.name, ok: v === 0 || (v === null && !!w.ok), detail: w.detail });
    }
    return out;
  }

}

// The node prints the uplink payload after a sampling run. A "Payload" line may be longer than expected when
// old slots could not be erased (their bytes come after ours); other lines must match the length exactly.
export function findPayload(lines, expectLen) {
  const bytesOf = l => hexTokens(l.replace(/^[^=:]*[=:]/, ''));
  const tagged = lines.find(l => /payload/i.test(l));
  if (tagged) { const b = bytesOf(tagged); if (b.length >= expectLen) return b; }
  for (const l of lines) { const b = bytesOf(l); if (b.length === expectLen) return b; }
  return null;
}

// Find the newest stored record in AT+PLDTA output that fits the layout. A record may be the whole message
// (battery + PAYVER + readings) or the readings only, possibly cut at 55 bytes.
export const RECORD_MAX = 55;
// Real RS485-LB v1.3.1 output (bench, Dec 2026): one record per line, which Bluetooth may split in two:
//   0001-0002 2026/11/18 14:01:25 24 0f a2 01 ff ff ... 3f 15
//   <slots> <date> <time, node clock> <length in bytes, decimal> <the whole message, battery bytes first>
export function readStoredRecords(lines) {
  const HEAD = /^\s*(\d{4}-\d{4})\s+(\d{4}\/\d{1,2}\/\d{1,2})\s+(\d{1,2}:\d{2}:\d{2})\s+(\d+)\s*(.*)$/;
  const recs = [];
  for (const l of lines) {
    const m = HEAD.exec(l);
    if (m) { recs.push({ slots: m[1], at: m[2] + ' ' + m[3], len: +m[4], hex: m[5] }); continue; }
    const last = recs.at(-1);
    if (last && /^[\s0-9a-f]+$/i.test(l) && hexTokens(last.hex).length < last.len) last.hex += ' ' + l;   // the split-off rest
  }
  for (const r of recs) r.bytes = hexTokens(r.hex).slice(0, r.len);
  return recs;
}
const recordTime = r => Date.parse(r.at.replace(/\//g, '-').replace(' ', 'T') + 'Z') || 0;
export function parseStoredRecord(lines, layout) {
  const recs = readStoredRecords(lines).sort((a, b) => recordTime(b) - recordTime(a));
  const newest = recs[0] ? { at: recs[0].at, len: recs[0].len } : null;
  for (const r of recs) {
    const b = r.bytes;
    let full = null, cut = false;
    if (b.length === layout.totalBytes) full = b;
    else if (layout.totalBytes > RECORD_MAX && b.length === RECORD_MAX) { full = b; cut = true; }
    if (!full) continue;
    const decoded = decodePayload(full.concat(new Array(Math.max(0, layout.totalBytes - full.length)).fill(0xFF)), layout);
    return { found: true, bytes: b, decoded, cut, at: r.at, newest, count: recs.length };
  }
  return { found: false, newest, count: recs.length };
}
