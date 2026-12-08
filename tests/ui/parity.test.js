// Feature-parity suite: drives the real page in Chromium and checks every feature still works, plus layout and
// accessibility rules. Run it before and after any restructuring; both must pass.
//   npm run test:ui          source files, served by serve.js
//   npm run test:ui:built    the single built file, opened from disk (file://)
// The "fake Bluetooth" runs drive the real Bluetooth code against the pretend device (tests/fake-bluetooth.js).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../../serve.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIN_TARGET = 44;                     // px, smallest tap target allowed
let browser, server, BASE, KIT;

before(async () => {
  browser = await chromium.launch();
  server = await serve(0, ROOT);           // also serves the test kit for file:// runs
  const origin = 'http://127.0.0.1:' + server.address().port;
  BASE = process.env.APP_URL || origin + '/index.html';
  KIT = origin;
});
after(async () => { await browser?.close(); server?.close(); });

// Pretend Web Bluetooth, installed before the page's own scripts run. The node is created on first use.
const fakeBleInit = ({ kit, quirks }) => {
  let bt = null;
  const load = async () => {
    if (bt) return bt;
    const [{ FakeBluetooth }, { SimNode }] = window.__FakeKit ? [window.__FakeKit, window.__FakeKit]
      : await Promise.all([import(kit + '/tests/fake-bluetooth.js'), import(kit + '/js/simulator.js')]);
    window.__sim = new SimNode({ devEui: 'A840410000000000', pin: '246810', ...quirks });
    return (bt = new FakeBluetooth([window.__sim]));
  };
  const facade = {
    getAvailability: async () => true,
    requestDevice: async o => (await load()).requestDevice(o),
    getDevices: async () => (await load()).getDevices(),
  };
  Object.defineProperty(Navigator.prototype, 'bluetooth', { configurable: true, get: () => facade });
};

async function newPage({ width = 1280, practice = true, fakeBle = false, quirks = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await ctx.addInitScript(([p]) => {
    try {
      localStorage.setItem('sondesetup.disclaimer.v1', '1');
      localStorage.setItem('sondesetup.practice', p ? '1' : '0');
      localStorage.setItem('sondesetup.simSpeed', '0.25');
    } catch {}
  }, [practice]);
  if (fakeBle && process.env.APP_URL) await ctx.addInitScript({ path: path.join(ROOT, 'tests/.kit.js') });   // built file: kit as a plain script
  if (fakeBle) await ctx.addInitScript(fakeBleInit, { kit: KIT, quirks: { speed: 0.1, echo: true, radioEvery: 9, radioDelayMs: 4500, ...quirks } });
  await page.goto(BASE);
  return page;
}
const go = (page, route) => page.evaluate(r => { location.hash = '#/' + r; }, route);
const click = (page, name, opts) => page.getByRole('button', { name, exact: false, ...opts }).first().click();

// Layout and accessibility audit of what is on screen now.
async function audit(page, where) {
  const issues = await page.evaluate(min => {
    const out = [];
    const vis = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !el.closest('[aria-hidden="true"], .print-only'); };
    const desc = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' "' + (el.textContent || el.placeholder || el.getAttribute('aria-label') || '').trim().slice(0, 40) + '"';
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) out.push('page scrolls sideways (' + document.documentElement.scrollWidth + ' px wide)');
    const targets = 'button, a.btn, nav a, select, input:not([type=checkbox]):not([type=radio]):not([type=file]):not(.hidden), summary, label.check';
    for (const el of document.querySelectorAll(targets)) {
      if (!vis(el) || el.closest('.term')) continue;
      const r = el.getBoundingClientRect();
      if (r.height < min - 0.5) out.push('small target (' + Math.round(r.height) + ' px tall): ' + desc(el));
    }
    for (const el of document.querySelectorAll('input:not([type=hidden]):not(.hidden), select, textarea')) {
      if (!vis(el) && el.type !== 'checkbox') continue;
      const named = el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title;
      if (!named) out.push('no label: ' + desc(el));
    }
    for (const el of document.querySelectorAll('button')) if (vis(el) && !(el.textContent.trim() || el.getAttribute('aria-label') || el.title)) out.push('button without a name');
    for (const el of document.querySelectorAll('img')) if (!el.hasAttribute('alt')) out.push('image without alt: ' + el.src.slice(-40));
    return out;
  }, MIN_TARGET);
  return issues.map(i => where + ': ' + i);
}

const ROUTES = ['home', 'setup', 'systems', 'reset', 'console', 'help', 'guide'];

// Full guided setup. Returns the page on the Finished step.
async function guidedSetup(page, { fakeBle = false, recordCheck = false } = {}) {
  const problems = [];
  await go(page, 'setup');
  const step = async title => { await page.getByRole('heading', { name: title, level: 2 }).first().waitFor({ timeout: 300000 }); problems.push(...await audit(page, 'setup/' + title)); };
  const next = () => page.locator('.wiz-nav button.primary').click();
  await step('Get ready'); await next();
  await step('Prepare the cable'); await page.locator('.stepbody input[type=checkbox]').first().check(); await next();
  await step('Wire it up'); await click(page, 'Yes, it reads about 12 V');
  for (const cb of await page.locator('.checklist input[type=checkbox]').all()) await cb.check();
  await next();
  await step('Power on'); await next();
  await step('Connect to the node');
  if (fakeBle) { await page.locator('#id_devEui').fill('0000'); await page.locator('#id_pin').fill('246810'); }
  else await click(page, 'Use the practice sticker');
  await page.locator('#btnConnect').click();
  await page.getByRole('heading', { name: 'Dragino node' }).waitFor({ timeout: 300000 });
  await step('Check the node'); await next();
  await page.getByText('The sonde answered over RS485').waitFor({ timeout: 300000 });
  await step('Check the sonde'); await next();
  await page.locator('.params').waitFor({ timeout: 600000 });
  await step('Choose readings');
  // Sensor serial numbers are hidden for now (the real sonde refuses the serial register with error 0x80).
  assert.equal(await page.getByText('Show each sensor').count(), 0);
  await next();
  await page.getByRole('button', { name: 'Program the node' }).waitFor({ timeout: 300000 });
  await step('Program'); await click(page, 'Program the node');
  await page.getByText('Test reading worked').waitFor({ timeout: 600000 });
  problems.push(...await audit(page, 'setup/after test'));
  // The record check is hidden until AT+PLDTA=10,0 is confirmed on the bench (SHOW_RECORD_CHECK in setup.js).
  assert.equal(await page.getByText('Optional second check').count(), 0);
  if (recordCheck && await page.getByText('Optional second check').count()) {   // runs again once the check is shown
    await page.getByText('Optional second check').click();
    await click(page, 'Press the node button (practice)');
    // The page stays on Program & test: a reconnect box appears inside the check, password already filled in.
    await page.getByText('The Bluetooth connection dropped').waitFor({ timeout: 20000 });
    assert.equal(await page.getByRole('heading', { name: 'Program & test', level: 2 }).count(), 1);
    await page.locator('.stepbody').getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByText('The Bluetooth connection dropped').waitFor({ state: 'detached', timeout: 120000 });
    await page.getByText('Optional second check').waitFor({ timeout: 120000 });
    if (!await page.locator('details.card[open]').count()) await page.getByText('Optional second check').click();
    await click(page, 'Read the stored message');
    await page.getByText('copy of the message decodes').waitFor({ timeout: 60000 });
    problems.push(...await audit(page, 'setup/record check'));
  }
  await click(page, 'Finish');
  await page.getByRole('heading', { name: 'All set!' }).waitFor();
  assert.equal(await page.getByText('Sensor serial numbers').count(), 0);   // hidden for now, see above
  problems.push(...await audit(page, 'setup/Finished'));
  return problems;
}

test('every page opens without errors, at phone and desktop width', { timeout: 120000 }, async () => {
  const problems = [];
  for (const width of [360, 1280]) {
    const page = await newPage({ width });
    for (const r of ROUTES) {
      await go(page, r); await page.waitForTimeout(150);
      assert.ok(await page.locator('#view').innerText().then(t => t.trim().length > 20), r + ' is empty');
      problems.push(...await audit(page, r + '@' + width));
    }
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
  assert.deepEqual(problems, []);
});

test('practice mode: full guided setup, decoders, saved system, CSV export, quick test', { timeout: 900000 }, async () => {
  const page = await newPage();
  const problems = await guidedSetup(page, { recordCheck: true });
  for (const name of ['Decoder for TTN', 'Decoder for ChirpStack', 'Decoder for ThingsBoard']) {
    const [d] = await Promise.all([page.waitForEvent('download'), click(page, name)]);
    const text = await (await d.createReadStream()).toArray().then(b => Buffer.concat(b).toString());
    assert.match(text, /temperature/, name);
  }
  await click(page, 'Disconnect and finish');
  await page.getByRole('heading', { name: /systems/i }).first().waitFor();
  const [csv] = await Promise.all([page.waitForEvent('download'), click(page, 'Download spreadsheet (CSV)')]);
  assert.match(csv.suggestedFilename(), /\.csv$/);
  for (const r of ROUTES) { await go(page, r); await page.waitForTimeout(150); problems.push(...await audit(page, r + ' (after setup)')); }
  assert.deepEqual(page.errors, []);
  assert.deepEqual(problems, []);
  await page.context().close();
});

test('fake Bluetooth: full guided setup through the real Bluetooth code, with bench quirks', { timeout: 900000 }, async () => {
  const page = await newPage({ practice: false, fakeBle: true });
  const problems = await guidedSetup(page, { fakeBle: true });
  const log = await page.evaluate(() => window.__sim.cmdCount);
  assert.ok(log > 30);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(problems, []);
  await page.context().close();
});

test('fake Bluetooth: AT console sends a command and shows the reply; radio lines are not answers', { timeout: 120000 }, async () => {
  const page = await newPage({ practice: false, fakeBle: true });
  await go(page, 'console');
  await page.locator('input[type=password]').first().fill('246810');
  await click(page, 'Connect');
  const cmd = page.getByPlaceholder(/Type an AT command/);
  await cmd.waitFor({ timeout: 60000 });
  await cmd.fill('AT+VER=?'); await cmd.press('Enter');
  await page.getByText('US915 v1.3.2').first().waitFor({ timeout: 20000 });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('fake Bluetooth: a wrong password keeps the connection; retyping it logs in', { timeout: 120000 }, async () => {
  const page = await newPage({ practice: false, fakeBle: true });
  await go(page, 'console');
  const pw = page.locator('input[type=password]').first();
  await pw.fill('000000'); await click(page, 'Connect');
  await page.getByText('Password not accepted').first().waitFor({ timeout: 60000 });
  await page.getByText('still open').first().waitFor({ timeout: 5000 });
  await pw.fill('246810'); await page.getByRole('button', { name: 'Try the password again' }).click();
  await page.getByPlaceholder(/Type an AT command/).waitFor({ timeout: 60000 });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('fake Bluetooth: after a wrong password the console can type, and "Disconnect and connect again" starts fresh', { timeout: 180000 }, async () => {
  const page = await newPage({ practice: false, fakeBle: true });
  await go(page, 'console');
  const pw = page.locator('input[type=password]').first();
  await pw.fill('000000'); await click(page, 'Connect');
  await page.getByText('Password not accepted').first().waitFor({ timeout: 60000 });
  assert.match(await page.locator('#connText').innerText(), /Password not accepted/);
  assert.equal(await page.locator('.drawer .cmdline input').isEnabled(), true);
  assert.match(await page.locator('.drawer .term').textContent(), /password "000000"/);
  await pw.fill('246810');
  await page.getByRole('button', { name: 'Disconnect and connect again' }).click();
  await page.getByPlaceholder(/Type an AT command/).waitFor({ timeout: 60000 });
  assert.match(await page.locator('.drawer .term').textContent(), /Disconnected/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('practice mode: quick setup with a native instrument (Level TROLL 500)', { timeout: 600000 }, async () => {
  const page = await newPage();
  await page.evaluate(() => localStorage.setItem('sondesetup.practiceModel', 'level-troll-500'));
  await page.reload();
  await go(page, 'home'); await click(page, 'Quick setup');
  await click(page, 'Use the practice sticker');
  await page.locator('#btnConnect').click();
  await page.getByRole('heading', { name: 'Dragino node' }).waitFor({ timeout: 300000 });
  await page.locator('.wiz-nav button.primary').click();
  await page.getByText('The sonde answered over RS485').waitFor({ timeout: 300000 });
  assert.match(await page.locator('.stepbody').innerText(), /Level TROLL 500/);
  await page.locator('.wiz-nav button.primary').click();
  await page.locator('.params').waitFor({ timeout: 600000 });
  await page.locator('.wiz-nav button.primary').click();
  await click(page, 'Program the node');
  await page.getByText('Test reading worked').waitFor({ timeout: 600000 });
  // The node has no battery command; the battery comes from the test reading and goes into the saved record.
  const bat = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('sondesetup.devices.v1')) || {}).map(d => JSON.stringify(d)).join(' '));
  assert.match(bat, /3\.714/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('practice mode: reset clears the node', { timeout: 300000 }, async () => {
  const page = await newPage();
  await go(page, 'reset');
  await click(page, 'Connect');
  const btn = page.locator('button.danger').first();
  await btn.waitFor({ timeout: 60000 }); await btn.click();
  await page.locator('#overlayRoot').getByRole('button', { name: 'Reset', exact: true }).click();
  await page.getByText('Reset complete.').waitFor({ timeout: 120000 });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});
