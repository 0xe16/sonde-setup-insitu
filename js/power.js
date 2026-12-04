// Battery estimate for one node + sonde + booster. All inputs are documented figures; every assumption is listed
// so the estimate can be checked or adjusted. Sources: Dragino RS485-LB manual (1.3, 1.4), Aqua TROLL 500 spec sheet.
import { sampleSeconds } from './planner.js';
import { getModel } from './sonde.js';

export const ASSUMPTIONS = {
  batteryMah: 8500,          // RS485-LB Li-SOCl2 (RS485-LB2: 19000)
  usableFraction: 0.8,       // Li-SOCl2 loses capacity with pulsed loads and cold; keep 20 % margin
  batteryV: 3.6,
  batteryMaxMa: 130,         // Dragino: max continuous current 130 mA (2 A for 1 s)
  sleepUa: 5,                // Dragino: sleep 5 uA @ 3.3 V
  txMa: 125,                 // Dragino: LoRa transmit 125 mA @ 20 dBm
  awakeMa: 5,                // node MCU awake while sampling (estimate)
  rxWindowMs: 200,           // two Class A receive windows (estimate)
  rxMa: 12,
  sondeV: 12,                // booster output
  boostEfficiency: 0.8,      // battery -> node 5 V -> booster 12 V, combined (estimate)
};

// LoRa time on air (Semtech AN1200.13), 125 kHz, CR 4/5, 8-symbol preamble, explicit header, CRC on.
export function airtimeMs(payloadBytes, sf) {
  const bw = 125000, tSym = Math.pow(2, sf) / bw * 1000, de = sf >= 11 ? 1 : 0, pl = payloadBytes + 13;   // +13 LoRaWAN overhead
  const n = 8 + Math.max(Math.ceil((8 * pl - 4 * sf + 28 + 16) / (4 * (sf - 2 * de))) * 5, 0);
  return (8 + 4.25) * tSym + n * tSym;
}
// US915: DR0 SF10 ... DR3 SF7. With ADR on we assume the worst case (DR0).
export const sfForDr = dr => 10 - (dr ?? 0);

// Method (battery-side charge per reading cycle, in mAh):
//   1. Sonde power at its input:      P = V_sonde x I_sonde
//   2. Battery current for that:      I = P / (eta x V_batt), eta = combined efficiency of the node's 5 V output
//                                     stage and the external booster (battery -> 5 V -> 12 V)
//   3. Sonde phase charge:            (I + node awake current) x on-time
//   4. Radio:                          TX current x time on air, plus the two receive windows
//   5. Sleep:                          node sleep current x rest of the interval (the sonde is unpowered then)
//   6. Per day = per cycle x cycles/day; life = usable capacity / per day.
// Sonde measuring power comes from the model (js/sonde.js, each figure with its source). Where a model publishes no
// maximum, the worst case is the typical figure (and the UI says so).
export function estimatePower(layout, rate, { intervalMin, warmupMs }, a = ASSUMPTIONS) {
  const model = getModel(layout.model), pw = model?.power || getModel('aqua-troll-500').power;
  const onS = sampleSeconds(layout, warmupMs);                          // upper bound: warm-up + max reply wait per slot
  const sf = sfForDr(rate.adr ? 0 : rate.dr);
  const air = airtimeMs(layout.totalBytes, sf);
  const cycle = sondeW => {                                              // W at the sonde
    const battMa = sondeW / (a.boostEfficiency * a.batteryV) * 1000;      // mA drawn from the battery for it
    const onMa = battMa + a.awakeMa;
    const sonde = onMa * onS / 3600;                                      // mAh
    const tx = a.txMa * air / 3.6e6, rx = a.rxMa * a.rxWindowMs / 3.6e6;
    const sleepS = Math.max(0, intervalMin * 60 - onS - air / 1000);
    const sleep = a.sleepUa / 1000 * sleepS / 3600;
    return { sondeW, battMa, onMa, sonde, tx, rx, sleepS, sleep, total: sonde + tx + rx + sleep };
  };
  const typ = cycle(pw.typW), max = cycle(pw.maxW ?? pw.typW);
  const perDay = 1440 / intervalMin, usable = a.batteryMah * a.usableFraction;
  return {
    sondeOnS: onS, sf, power: pw, maxPublished: pw.maxW != null, modelName: model?.name || '', airtimeMs: Math.round(air), airtimePerDayS: Math.round(air * perDay / 100) / 10, perDay, usable,
    typ, max,
    mahPerReading: typ.total, mahPerDay: typ.total * perDay, mahPerDayMax: max.total * perDay,
    daysTyp: usable / (typ.total * perDay), daysMax: usable / (max.total * perDay),
    peakMaTyp: Math.round(typ.onMa), peakMaMax: Math.round(max.onMa), overBatteryLimit: max.onMa > a.batteryMaxMa,
    fairUseOk: air * perDay / 1000 <= 30,                                    // The Things Network fair use: 30 s/day
  };
}

// The worked calculation shown under each estimate (typical sonde current), as [step, working, result] rows.
export function powerWorking(e, a = ASSUMPTIONS) {
  const t = e.typ, f = (x, d = 1) => x.toFixed(d);
  return [
    ['Sonde power while measuring', (e.modelName ? e.modelName + ': ' : '') + (e.power.estimate ? 'estimate' : 'specification'), f(t.sondeW, 3) + ' W'],
    ['Battery current for the sonde', f(t.sondeW, 3) + ' W ÷ (' + Math.round(a.boostEfficiency * 100) + '% × ' + a.batteryV + ' V)', f(t.battMa) + ' mA'],
    ['Plus the node while it samples', f(t.battMa) + ' + ' + a.awakeMa + ' mA', f(t.onMa) + ' mA'],
    ['Charge while the sonde is on', f(t.onMa) + ' mA × ' + e.sondeOnS + ' s ÷ 3600', f(t.sonde, 3) + ' mAh'],
    ['Charge to transmit', a.txMa + ' mA × ' + (e.airtimeMs / 1000).toFixed(3) + ' s (SF' + e.sf + ' time on air) ÷ 3600', f(t.tx, 4) + ' mAh'],
    ['Charge to listen for replies', a.rxMa + ' mA × ' + (a.rxWindowMs / 1000).toFixed(1) + ' s ÷ 3600', f(t.rx, 4) + ' mAh'],
    ['Charge while asleep', a.sleepUa + ' µA × ' + Math.round(t.sleepS) + ' s ÷ 3600', f(t.sleep, 4) + ' mAh'],
    ['Per reading cycle', 'sum of the four charges above', f(t.total, 3) + ' mAh'],
    ['Per day', f(t.total, 3) + ' mAh × ' + f(e.perDay, 1) + ' readings', f(t.total * e.perDay) + ' mAh'],
    ['Battery life', a.batteryMah + ' mAh × ' + Math.round(a.usableFraction * 100) + '% usable ÷ ' + f(t.total * e.perDay) + ' mAh/day', Math.round(e.daysTyp) + ' days'],
  ];
}

export const lifeText = d => d >= 730 ? (d / 365).toFixed(1) + ' years' : d >= 60 ? Math.round(d / 30.4) + ' months' : Math.round(d) + ' days';
