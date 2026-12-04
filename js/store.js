// Saved systems (node + sonde) in this browser. Never throws: storage can be blocked or cleared.
const KEY = 'sondesetup.devices.v1';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const write = all => { try { localStorage.setItem(KEY, JSON.stringify(all)); return true; } catch { return false; } };

export const listDevices = () => Object.values(read()).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
export const getDevice = devEui => read()[devEui] || null;
export function saveDevice(devEui, patch) {
  const all = read();
  all[devEui] = { ...(all[devEui] || { devEui, createdAt: new Date().toISOString() }), ...patch, devEui, updatedAt: new Date().toISOString() };
  write(all); return all[devEui];
}
export function deleteDevice(devEui) { const all = read(); delete all[devEui]; write(all); }

// Passwords are only kept if the user ticks "remember". Stored in this browser only, not encrypted.
const PKEY = 'sondesetup.pins.v1';
export const getPin = devEui => { try { return (JSON.parse(localStorage.getItem(PKEY)) || {})[devEui] || ''; } catch { return ''; } };
export function setPin(devEui, pin) {
  try { const all = JSON.parse(localStorage.getItem(PKEY)) || {}; if (pin) all[devEui] = pin; else delete all[devEui]; localStorage.setItem(PKEY, JSON.stringify(all)); } catch {}
}
