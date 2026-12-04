// Text session with the Dragino node over any transport (Bluetooth, USB serial or the simulator).
// Handles line reassembly, request/response matching, PIN login and Modbus reads tunnelled through AT+CFGDEV.
import { hx, hexTokens, findReadReply, findWriteReply, readFrame, writeFrame2, looksLikeLineNoise, EXCEPTIONS } from './modbus.js';
export const BUILD = 12;          // bump in session.js, workflow.js, app.js, planner.js and main.js together

const TERMINAL = /^(OK|ERROR|AT_ERROR|AT_PARAM_ERROR|AT_BUSY_ERROR|AT_NO_NET_JOINED)\b/i;
const FAIL = /^(ERROR|AT_ERROR|AT_PARAM_ERROR|AT_BUSY_ERROR)\b/i;
const LOCKED = /password/i;                      // the console asks for the password: no point waiting for OK
// LoRaWAN radio messages the node prints at any time, also in the middle of a reply. They are not part of any answer.
export const RADIO = /^\s*(\*{3,}\s*UpLinkCounter|TX on freq|txDone|RX on freq|rxTimeout|rxDone|RX_TIMEOUT|TX_TIMEOUT|Join_Request|JoinRequest|Join Accept|JOINED|Start Tx events|Stop Tx events)/i;
export const RESTART = /Dragino OTA bootloader/i;   // banner printed when the node restarts (console locked again)
export const PIN_TTL_MS = 5 * 60000;             // the PIN unlock expires about 5 min after unlocking, whatever the traffic
export const BUSY_RETRY_MS = 3000;
export const BUSY_GIVE_UP_MS = 30000;
export const KEEPALIVE_IDLE_MS = 20000;
export const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(new CancelledError()); }, { once: true });
});
export class CancelledError extends Error { constructor() { super('Cancelled'); this.name = 'CancelledError'; } }
export const checkAbort = signal => { if (signal?.aborted) throw new CancelledError(); };

// Commands that change node settings. Read-only mode blocks them.
export const isWriteCmd = c => /^AT\+[A-Z0-9]+=(?!\?)/i.test(c) && !/^AT\+(GETSENSORVALUE|CFGDEV|PLDTA)=/i.test(c) || /^(ATZ|AT\+FDR)\b/i.test(c);

export class Session {
  // timeScale < 1 shortens every timeout and wait (tests only).
  constructor(transport, { eol = '\r\n', timeScale = 1 } = {}) {
    this.t = transport; this.eol = eol; this.k = timeScale;
    this.rx = ''; this.flushT = null; this.waiters = new Set(); this.listeners = new Set();
    this.readOnly = false; this.chain = Promise.resolve();
    this.unlockedAt = 0; this.lastTraffic = Date.now();
    transport.onData(bytes => this._onData(bytes));
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(type, text, extra) { for (const fn of this.listeners) fn({ type, text, at: new Date(), quiet: !!this._quiet, ...extra }); }

  _onData(bytes) {
    this._emit('raw', bytes);
    this.lastTraffic = Date.now();
    this.rx += typeof bytes === 'string' ? bytes : new TextDecoder('iso-8859-1').decode(bytes);
    let i;
    while ((i = this.rx.indexOf('\n')) >= 0) {
      const line = this.rx.slice(0, i).replace(/\r$/, ''); this.rx = this.rx.slice(i + 1);
      if (line.trim()) this._line(line);
    }
    clearTimeout(this.flushT);
    this.flushT = setTimeout(() => { if (this.rx.trim()) this._line(this.rx.trim()); this.rx = ''; }, 250); // prompts without newline
  }
  _line(line) {
    // Radio lines are shown in the log but never taken as an answer; they do restart the reply timeout,
    // because the node answers late (up to about 10 s) while the radio is busy.
    if (RADIO.test(line)) { this._emit('radio', line); for (const w of [...this.waiters]) w.activity(); return; }
    if (RESTART.test(line)) { this.unlockedAt = 0; this._emit('info', 'The node restarted. Its console is locked again.'); }
    this._emit('rx', line); for (const w of [...this.waiters]) w(line);
  }

  // Writes are queued; a failed write does not block the ones after it.
  writeRaw(str, { secret = false } = {}) {
    // The password is shown in quotes so stray spaces are visible (labs keep the log as a record: not hidden).
    this._emit('tx', secret ? 'password "' + str.replace(/[\r\n]+$/, '') + '"' : str.replace(/[\r\n]+$/, ''));
    this.lastTraffic = Date.now();
    const p = this.chain.catch(() => {}).then(() => this.t.write(str));
    this.chain = p;
    p.catch(e => this._emit('info', 'Could not send to the node: ' + (e.message || e)));
    return p;
  }
  send(cmd) {
    if (this.readOnly && isWriteCmd(cmd)) { this._emit('info', 'Blocked by read-only mode: ' + cmd); return false; }
    return this.writeRaw(cmd + this.eol);
  }

  // Collect lines until `done(lines)` returns truthy, or until nothing arrives for `timeout` ms (any line, radio
  // lines included, restarts the clock; `maxMs` caps the total). Returns {lines, timedOut, writeError}.
  collect(sendFn, { timeout = 4000, maxMs = null, done, grace = 0, signal } = {}) {
    timeout *= this.k; grace *= this.k;
    const cap = (maxMs ?? timeout / this.k * 4) * this.k;
    return new Promise((resolve, reject) => {
      const lines = []; let finished = false, graceT = null, idleT = null, writeError = null;
      const stop = () => { finished = true; clearTimeout(idleT); clearTimeout(capT); clearTimeout(graceT); this.waiters.delete(w); signal?.removeEventListener('abort', onAbort); };
      const finish = timedOut => { if (finished) return; stop(); resolve({ lines, timedOut, writeError }); };
      const onAbort = () => { if (finished) return; stop(); reject(new CancelledError()); };
      const arm = () => { clearTimeout(idleT); idleT = setTimeout(() => finish(true), timeout); };
      const w = l => {
        lines.push(l); arm(); const d = done(lines, l);
        if (d === true) finish(false);
        else if (d === 'grace') { clearTimeout(graceT); graceT = setTimeout(() => finish(false), grace); }
      };
      w.activity = arm;
      const capT = setTimeout(() => finish(true), cap);
      if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }); }
      this.waiters.add(w);
      const sent = sendFn();
      if (sent === false) finish(false);
      else if (sent?.then) sent.then(() => { if (!idleT) arm(); }, e => { writeError = e; finish(true); });   // the reply clock starts once sent
      else arm();
    });
  }

  // Send an AT command and wait for OK/ERROR. Returns {ok, error, value, lines, timedOut, blocked, writeError}.
  // - PIN older than 5 min: log in again first.
  // - AT_BUSY_ERROR (node busy after a button press or an uplink): try again every 3 s, for up to 30 s.
  // - Failed and the console turns out to be locked again: log in again and retry once.
  async exchange(cmd, opts = {}) {
    await this.freshen(opts.signal);
    const t0 = Date.now();
    let r = await this._exchange(cmd, opts);
    while (/AT_BUSY_ERROR/i.test(r.error || '') && Date.now() - t0 < BUSY_GIVE_UP_MS * this.k) {
      this._emit('info', 'The node is busy. Trying again in 3 s.');
      await sleep(BUSY_RETRY_MS * this.k, opts.signal);
      r = await this._exchange(cmd, opts);
    }
    if (!r.ok && !r.blocked && !r.writeError && await this.relock(opts.signal, r.lines)) r = await this._exchange(cmd, opts);
    return r;
  }

  // The PIN unlock runs out about 5 min after unlocking. Past that, send the PIN again before the next command,
  // so the command itself is not taken as a (wrong) password.
  async freshen(signal) {
    if (!this.pin || this._recovering || !this.unlockedAt || Date.now() - this.unlockedAt < PIN_TTL_MS * this.k) return;
    this._emit('info', 'Password unlock is about to run out. Sending the password again.');
    this._recovering = true;
    try { await this.login(this.pin, { signal }); } finally { this._recovering = false; }
  }

  // Deterministic lock check: only called after a failure. Probe with AT+VER=?; if that fails too, re-send the password.
  async relock(signal, lines = []) {
    if (!this.pin || this._recovering) return false;
    this._recovering = true;
    try {
      if (!/password/i.test(lines.join(' '))) {
        const probe = await this._exchange('AT+VER=?', { timeout: 4000, signal });
        if (probe.ok) return false;                         // console is unlocked: the failure was real
      }
      this._emit('info', 'Node console seems locked (password timeout). Sending the password again (auto-fix).');
      const l = await this.login(this.pin, { signal });
      if (l.ok) this._emit('info', 'Logged in again.');
      return l.ok;
    } finally { this._recovering = false; }
  }

  async _exchange(cmd, { timeout = 4000, maxMs, signal } = {}) {
    let blocked = false;
    const echo = cmd.trim().toLowerCase();
    const r = await this.collect(() => { const s = this.send(cmd); if (s === false) blocked = true; return s; },
      { timeout, maxMs, signal, done: (_, l) => TERMINAL.test(l.trim()) || LOCKED.test(l) });
    const body = r.lines.map(l => l.trim()).filter(l => l && l.toLowerCase() !== echo && !TERMINAL.test(l));
    const ok = r.lines.some(l => /^OK\b/i.test(l.trim()));
    const error = r.lines.find(l => FAIL.test(l.trim()))?.trim() || null;
    return { ok, error, value: body[0] ?? '', body, lines: r.lines, timedOut: r.timedOut, blocked, writeError: r.writeError };
  }

  // Send the device password, then confirm with AT+VER=? (the order proven on the bench).
  // - No reply: the node may be busy (~15 s after a button press, the PIN goes unanswered), so the PIN is sent
  //   again every 3 s, up to 6 times. A locked console takes any input as a password attempt, so an AT command is
  //   never used as a probe before the PIN got an answer.
  // - "Incorrect Password": stop. Do not keep guessing.
  // - Already unlocked: the node answers the PIN with AT_ERROR, and AT+VER=? then answers OK.
  async login(pin, { signal } = {}) {
    const sendPin = () => this.collect(() => this.writeRaw(pin + this.eol, { secret: true }),
      { timeout: 2500, maxMs: 2500, signal, done: (_, l) => /password|ok\b|error/i.test(l) ? 'grace' : false, grace: 300 });
    let r;
    for (let i = 0; i < 6; i++) {
      r = await sendPin();
      if (r.writeError) return { ok: false, code: 'WRITE_FAILED', lines: [] };
      if (r.lines.length && !/AT_BUSY_ERROR/i.test(r.lines.join(' '))) break;
      if (i < 5) { this._emit('info', 'No answer to the password yet (the node may be busy). Sending it again.'); await sleep(500 * this.k, signal); }   // + 2.5 s waiting = one try every 3 s
    }
    const said = r.lines.join(' ');
    if (/incorrect|wrong|invalid/i.test(said)) return { ok: false, code: 'WRONG_PIN', lines: r.lines };
    if (!r.lines.length) return { ok: false, code: 'NO_RESPONSE', lines: [] };
    let probe = await this._exchange('AT+VER=?', { timeout: 4000, signal });
    for (let t0 = Date.now(); /AT_BUSY_ERROR/i.test(probe.error || '') && Date.now() - t0 < BUSY_GIVE_UP_MS * this.k;) {
      await sleep(BUSY_RETRY_MS * this.k, signal); probe = await this._exchange('AT+VER=?', { timeout: 4000, signal });
    }
    if (probe.ok) {
      this.pin = pin;
      if (!/AT_ERROR/i.test(said) || !this.unlockedAt) this.unlockedAt = Date.now();   // AT_ERROR = it was still unlocked
      return { ok: true, version: probe.value, lines: r.lines.concat(probe.lines) };
    }
    if (/password/i.test(probe.lines.join(' '))) return { ok: false, code: 'WRONG_PIN', lines: r.lines.concat(probe.lines) };
    return { ok: false, code: 'NO_OK', lines: r.lines.concat(probe.lines) };
  }

  // Keep the Bluetooth link alive: after 20 s with no traffic, send a quiet AT+VER=?. The link itself stays up for
  // 9-12 minutes idle on the bench; this stops it dropping between steps. Skipped while anything else is running.
  startKeepAlive({ isBusy = () => false } = {}) {
    this.stopKeepAlive();
    this._ka = setInterval(async () => {
      if (this._kaRunning || this.waiters.size || this._recovering || isBusy() || !this.pin) return;
      if (Date.now() - this.lastTraffic < KEEPALIVE_IDLE_MS * this.k) return;
      this._kaRunning = true; this._quiet = true;
      try { await this.exchange('AT+VER=?'); } catch {} finally { this._quiet = false; this._kaRunning = false; }
    }, 5000 * this.k);
  }
  stopKeepAlive() { clearInterval(this._ka); this._ka = null; }

  // Modbus read through AT+CFGDEV. The node echoes the command, prints "RETURN DATA:", then the reply ~4.6 s later.
  async modbus(frame, match, { timeout = 9000, signal } = {}) {
    await this.freshen(signal);
    const echo = l => /^AT\+/i.test(l.trim());
    const parse = lines => {
      const bytes = hexTokens(lines.filter(l => !echo(l)).join(' '));
      return { bytes, hit: match(bytes) };
    };
    const r = await this.collect(() => this.send('AT+CFGDEV=' + frame.map(hx).join(' ') + ',1'), {
      timeout, signal, grace: 1200,
      done: lines => { const p = parse(lines); const last = lines[lines.length - 1]; if (p.hit || LOCKED.test(last)) return true; return TERMINAL.test(last.trim()) ? 'grace' : false; },
    });
    const p = parse(r.lines);
    if (p.hit?.data) return { data: p.hit.data, raw: r.lines };
    if (p.hit?.ok) return { ok: true, raw: r.lines };
    if (p.hit?.err === 'exception') return { err: 'EXCEPTION', code: p.hit.code, detail: 'Modbus exception ' + p.hit.code + ' (' + (EXCEPTIONS[p.hit.code] || 'unknown') + ')', raw: r.lines };
    if (/NULL/i.test(r.lines.join(' '))) return { err: 'NO_REPLY', detail: 'the sonde did not answer (node printed NULL)', raw: r.lines };
    if (looksLikeLineNoise(p.bytes.slice(-8))) return { err: 'LINE_NOISE', detail: 'reply bytes are all 00 or FF', raw: r.lines };
    if (r.writeError) return { err: 'WRITE_FAILED', detail: r.writeError.message, raw: r.lines };
    if (/AT_BUSY_ERROR/i.test(r.lines.join(' '))) return { err: 'BUSY', detail: 'the node was busy', raw: r.lines };
    if (!r.lines.length) return { err: 'NODE_SILENT', detail: 'the node printed nothing', raw: r.lines };
    return { err: 'NO_REPLY', detail: 'no valid Modbus reply', raw: r.lines };
  }

  // Read holding registers with one retry (the first frame after a pause often only wakes the sonde).
  async readRegs(slave, addr, count, { retries = 1, signal, timeout } = {}) {
    let r, relocked = false;
    const t0 = Date.now();
    for (let i = 0; i <= retries; i++) {
      r = await this.modbus(readFrame(slave, addr, count), b => findReadReply(b, slave, count), { signal, timeout });
      if (r.data || r.err === 'EXCEPTION' || r.err === 'WRITE_FAILED') return r;
      if (r.err === 'BUSY' && Date.now() - t0 < BUSY_GIVE_UP_MS * this.k) { this._emit('info', 'The node is busy. Trying again in 3 s.'); await sleep(BUSY_RETRY_MS * this.k, signal); i--; continue; }
      if (!relocked && (r.err === 'NODE_SILENT' || /password/i.test(r.raw.join(' '))) && (relocked = await this.relock(signal, r.raw))) i--;   // retry without using up a retry
    }
    return r;
  }
  async writeRegs2(slave, addr, b4, { signal } = {}) {
    return this.modbus(writeFrame2(slave, addr, b4), b => findWriteReply(b, slave, addr), { signal });
  }
}
