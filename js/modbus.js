// Modbus RTU helpers. Pure functions, no DOM: shared by the app, the simulator and the tests.

export const hx = n => (n & 0xFF).toString(16).padStart(2, '0').toUpperCase();
export const hexOf = bytes => Array.from(bytes, hx).join(' ');

export function crc16(bytes) {
  let crc = 0xFFFF;
  for (const b of bytes) {
    crc ^= b & 0xFF;
    for (let i = 0; i < 8; i++) crc = (crc & 1) ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
  }
  return [crc & 0xFF, crc >>> 8];               // low byte first on the wire
}
export const withCrc = bytes => [...bytes, ...crc16(bytes)];
export const crcOk = frame => {
  if (frame.length < 4) return false;
  const [lo, hi] = crc16(frame.slice(0, -2));
  return frame[frame.length - 2] === lo && frame[frame.length - 1] === hi;
};

// Function 03 request (no CRC; the node appends it when the ",1" flag is used).
export const readFrame = (slave, addr, count) =>
  [slave, 3, addr >> 8, addr & 255, count >> 8, count & 255];

// Function 16 request writing 2 registers (one float/uint32).
export const writeFrame2 = (slave, addr, b4) =>
  [slave, 0x10, addr >> 8, addr & 255, 0, 2, 4, ...b4];

export const u16 = (d, i = 0) => ((d[i] << 8) | d[i + 1]) >>> 0;
export const u32 = (d, i = 0) => (((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0);

// Big-endian IEEE754 float without typed arrays (same maths as the ThingsBoard decoder).
export function f32(d, i = 0) {
  const bits = u32(d, i);
  const sign = (bits >>> 31) === 0 ? 1 : -1, exp = (bits >>> 23) & 0xFF, man = bits & 0x7FFFFF;
  if (exp === 0xFF) return man ? NaN : sign * Infinity;
  if (exp === 0) return sign * man * Math.pow(2, -149);
  return sign * (1 + man / 8388608) * Math.pow(2, exp - 127);
}
export function floatBytes(x) {
  const dv = new DataView(new ArrayBuffer(4)); dv.setFloat32(0, x, false);
  return [dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)];
}

// Pull hex byte tokens out of free text the node prints.
export const hexTokens = text => (String(text).match(/\b[0-9a-fA-F]{2}\b/g) || []).map(t => parseInt(t, 16));

// Find a function-03 reply (or exception) for `slave` inside a byte stream.
export function findReadReply(bytes, slave, count) {
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes[i] === slave && bytes[i + 1] === 0x83) return { err: 'exception', code: bytes[i + 2] };
    if (bytes[i] === slave && bytes[i + 1] === 3 && bytes[i + 2] === count * 2 && bytes.length - (i + 3) >= count * 2)
      return { data: bytes.slice(i + 3, i + 3 + count * 2) };
  }
  return null;
}
export function findWriteReply(bytes, slave, addr) {
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes[i] === slave && bytes[i + 1] === 0x90) return { err: 'exception', code: bytes[i + 2] };
    // In-Situ sondes echo the register number (address + 1), not the address: seen on a real Aqua TROLL 500.
    if (bytes[i] === slave && bytes[i + 1] === 0x10 && (u16(bytes, i + 2) === addr || u16(bytes, i + 2) === addr + 1)) return { ok: true };
  }
  return null;
}

// A reply consisting only of 00 or FF bytes is what a wrong parity/baud setting typically produces.
export const looksLikeLineNoise = bytes => bytes.length >= 4 && (bytes.every(b => b === 0) || bytes.every(b => b === 0xFF));

// Standard Modbus codes, plus In-Situ's extended codes (RDO PRO-X/Titan Modbus and SDI-12 Reference Guide rev 003,
// section 5.13). 0x80 was seen on a real Aqua TROLL 500 when reading the sensor serial register (block offset 6).
export const EXCEPTIONS = {
  1: 'illegal function', 2: 'illegal data address', 3: 'illegal data value',
  4: 'slave device failure', 5: 'acknowledge (still working)', 6: 'slave device busy',
  0x80: 'field mismatch: register, count and field size do not line up', 0x81: 'write-only register', 0x82: 'read-only register',
  0x83: 'access level', 0x84: 'illegal value written', 0x85: 'invalid command sequence',
  0x91: 'invalid sensor command sequence', 0x92: 'invalid sensor mode', 0x93: 'sensor port not in the current configuration',
  0x94: 'sensor missing', 0x95: 'sensor not compatible with the one configured', 0x96: 'sensor has no firmware',
};
