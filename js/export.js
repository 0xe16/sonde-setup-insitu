// Saved systems as rows for CSV / PDF. Older records without a power estimate get one computed from their settings.
import { buildLayout, chooseDataRate, intervalText } from './planner.js';
import { estimatePower, lifeText } from './power.js';
import { getModel, findReading, readingName, plcAddress } from './sonde.js';

// Records saved by the Aqua TROLL 500-only version have no model and store parameter IDs ("params").
export function normalize(d) {
  if (!d) return d;
  const model = d.model || 'aqua-troll-500';
  const readings = d.readings || (d.params || []).map(pid => plcAddress(pid) + 1);
  return { ...d, model, readings };
}
// A saved system's readings, in decoder order (register order on its model).
const sorted = d => (d.readings || []).slice().sort((a, b) => a - b);
const names = d => sorted(d).map(u => readingName(getModel(d.model), u));
const keys = d => sorted(d).map(u => findReading(getModel(d.model), u)?.key || 'register_' + u);

export function enrich(d) {
  d = normalize(d);
  let power = d.power;
  if (!power && d.readings?.length) {
    try { const L = buildLayout({ model: d.model, readings: d.readings, withQuality: d.withQuality, blockLayout: d.blockLayout }); power = estimatePower(L, chooseDataRate(L.totalBytes), { intervalMin: d.intervalMin || 20, warmupMs: d.warmupMs || 8000 }); } catch { power = null; }
  }
  return { ...d, power };
}

export const COLUMNS = [
  ['Name', d => d.nickname || ''], ['Node ID (DevEUI)', d => d.devEui], ['Config ID', d => d.configId || ''], ['Sensor serial numbers', d => (d.sensors || []).map(x => x.name + ': ' + x.serial).join('; ')], ['Sonde model', d => d.sonde?.model || ''], ['Sonde serial', d => d.sonde?.serial ?? ''],
  ['Sonde firmware', d => d.sonde?.firmware || ''], ['Node firmware', d => d.node?.firmware || ''], ['Node battery (V)', d => d.node?.batteryV ?? ''],
  ['Sonde model ID', d => d.model || ''],
  ['Readings', d => names(d).join('; ')], ['Telemetry keys (decoder order)', d => keys(d).join('; ')],
  ['Interval (min)', d => d.intervalMin ?? ''], ['Warm-up (s)', d => d.warmupMs ? d.warmupMs / 1000 : ''], ['Status codes sent', d => d.withQuality ? 'yes' : 'no'],
  ['Off-line value', d => d.offlineValue ?? 'sonde default (0)'], ['Message bytes', d => d.payloadBytes ?? ''], ['Data rate', d => d.dataRate || ''],
  ['Battery life typical (days)', d => d.power ? Math.round(d.power.daysTyp) : ''], ['Battery life worst case (days)', d => d.power ? Math.round(d.power.daysMax) : ''],
  ['Energy per day (mAh)', d => d.power ? d.power.mahPerDay.toFixed(1) : ''], ['Peak current (mA)', d => d.power ? d.power.peakMaTyp + '-' + d.power.peakMaMax : ''],
  ['Configured', d => d.configuredAt || ''], ['Test reading OK', d => d.testOk ? 'yes' : 'no'],
];

// Text starting with = + @ (or - not followed by a number) would run as a spreadsheet formula, so it is prefixed with '.
const FORMULA = /^([=+@]|-(?![\d.]))/;
const cell = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) || FORMULA.test(s) ? '"' + s.replace(/"/g, '""').replace(FORMULA, "'$1") + '"' : s; };
export function toCsv(devices) {
  const rows = devices.map(enrich);
  return '﻿' + [COLUMNS.map(c => cell(c[0])).join(','), ...rows.map(d => COLUMNS.map(c => cell(c[1](d))).join(','))].join('\r\n') + '\r\n';
}

export const summaryLines = d => [
  ['Node ID', d.devEui], ['Config ID', d.configId || '–'], ['Sonde', d.sonde ? d.sonde.model + ', S/N ' + d.sonde.serial + ', firmware ' + d.sonde.firmware : '–'],
  ['Node firmware', d.node?.firmware || '–'], ['Readings', names(d).join(', ') || '–'],
  ['Interval', d.intervalMin ? intervalText(d.intervalMin) : '–'], ['Message', d.payloadBytes ? d.payloadBytes + ' bytes, ' + (d.dataRate || '') : '–'],
  ['Battery life (est.)', d.power ? lifeText(d.power.daysTyp) + ' typical, ' + lifeText(d.power.daysMax) + ' worst case' : '–'],
  ['Configured', d.configuredAt ? new Date(d.configuredAt).toLocaleString() : '–'], ['Test reading', d.testOk ? 'passed' : 'not passed'],
  ...(d.sensors?.length ? [['Sensor serial numbers', d.sensors.map(x => x.name + ': ' + x.serial).join(', ')]] : []),
];
