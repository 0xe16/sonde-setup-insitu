// Read device details from a sticker: QR content (LoRa Alliance TR005 "LW:D0:..." or free text) or OCR text.

const HEX16 = /\b[0-9A-F]{16}\b/g, HEX32 = /\b[0-9A-F]{32}\b/;

// Text read from a photo (OCR) often confuses look-alike characters. Inside a hex value these can only be digits.
const OCR_FIX = { O: '0', Q: '0', I: '1', L: '1', S: '5', Z: '2', G: '6', T: '7' };
function hexAfter(up, labelRe, len) {
  const m = new RegExp(labelRe.source + '\\s*[:=.]?\\s*([0-9A-Z :.\\-]{' + len + ',' + (len * 2 + 16) + '})').exec(up);
  if (!m) return null;
  let hex = '';
  for (const ch of m[1]) {
    if (/[\s:.\-]/.test(ch)) continue;
    const c = /[0-9A-F]/.test(ch) ? ch : OCR_FIX[ch];
    if (!c || !/[0-9A-F]/.test(c)) break;                  // next word on the sticker: stop
    hex += c; if (hex.length === len) break;
  }
  return hex.length === len ? hex : null;
}

export function parseSticker(text) {
  const out = {};
  const t = String(text || '').replace(/\r/g, '');
  const up = t.toUpperCase();
  const lw = /LW:D0:([0-9A-F]{16}):([0-9A-F]{16})/.exec(up);           // TR005: JoinEUI then DevEUI
  if (lw) { out.appEui = lw[1]; out.devEui = lw[2]; }
  out.devEui ||= hexAfter(up, /DEV(?:ICE)?\s*[_-]?\s*EU[I1L]/, 16);
  out.appEui ||= hexAfter(up, /(?:APP|J[O0]IN)\s*[_-]?\s*EU[I1L]/, 16);
  out.appKey ||= hexAfter(up, /APP\s*[_-]?\s*KEY/, 32);
  const pin = /(?:PASSWORD|PASSWD|PWD|AT\s*PIN|PIN)\s*[:=]?\s*([0-9A-Za-z]{4,16})/i.exec(t);
  if (pin) out.pin = pin[1];
  if (!out.devEui) {                                                        // bare EUI: Dragino DevEUIs start with A84041
    const all = up.replace(/[\s:-]/g, ' ').match(HEX16) || [];
    out.devEui = all.find(x => x.startsWith('A84041')) || (all.length === 1 ? all[0] : undefined);
  }
  if (!out.appKey) { const k = HEX32.exec(up.replace(/[\s:-]/g, '')); if (k && (!out.devEui || !k[0].includes(out.devEui))) out.appKey = k[0]; }
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return out;
}

export const isDevEui = s => /^[0-9A-F]{16}$/.test(String(s || '').trim().toUpperCase());
// Node ID filter: all of it, part of it (e.g. the last 4 characters), or nothing (list every node).
export const isEuiFilter = s => /^[0-9A-F]{0,16}$/.test(String(s || '').trim().toUpperCase());
// Example shown in input boxes: a mask, never a real node.
export const EUI_MASK = 'A84041xxxxxxxxxx';

// Decode a QR code from an image/video frame: native BarcodeDetector first, jsQR from the CDN as a fallback.
let jsqr = null;
export async function decodeQr(source) {
  if ('BarcodeDetector' in window) {
    try {
      const det = new window.BarcodeDetector({ formats: ['qr_code', 'data_matrix', 'code_128'] });
      const r = await det.detect(source); if (r.length) return r.map(x => x.rawValue).join('\n');
      return null;
    } catch { /* fall through */ }
  }
  if (!jsqr) jsqr = (await import('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm')).default;
  const c = document.createElement('canvas');
  const w = source.videoWidth || source.naturalWidth || source.width, h = source.videoHeight || source.naturalHeight || source.height;
  if (!w || !h) return null;
  c.width = w; c.height = h; const ctx = c.getContext('2d'); ctx.drawImage(source, 0, 0, w, h);
  const r = jsqr(ctx.getImageData(0, 0, w, h).data, w, h);
  return r ? r.data : null;
}

// Printed text (no QR): Tesseract.js loaded on demand (~10 MB first time).
export async function readText(image, onProgress = () => {}) {
  const { createWorker } = await import('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/+esm');
  const worker = await createWorker('eng', 1, { logger: m => m.progress && onProgress(m.status, m.progress) });
  try { const { data } = await worker.recognize(prepareForOcr(image)); return data.text; } finally { await worker.terminate(); }
}

// Grayscale, stretch contrast, and enlarge small photos: printed stickers read far better this way.
function prepareForOcr(img) {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  const k = Math.min(3, Math.max(1, 2000 / w0));
  const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < p.length; i += 4) { const g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; p[i] = g; if (g < lo) lo = g; if (g > hi) hi = g; }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < p.length; i += 4) { const g = (p[i] - lo) * 255 / span; p[i] = p[i + 1] = p[i + 2] = g; }
  ctx.putImageData(d, 0, 0);
  return c;
}
