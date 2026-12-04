// Console side panel: available on every page. Shows the live node traffic; typing is blocked while the app
// itself is running a step (so a hand-typed command cannot interleave with a script).
import { h, $ } from './ui.js';
import { app } from './app.js';

const ts = d => d.toTimeString().slice(0, 8);
let drawer, term, input, sendBtn, lockMsg, toggleBtn;

export function initDrawer() {
  term = h('div', { class: 'term', role: 'log', 'aria-live': 'polite', tabindex: 0 });
  input = h('input', { type: 'text', placeholder: 'AT command', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'AT command' });
  sendBtn = h('button', { class: 'primary', onclick: send }, 'Send');
  lockMsg = h('div', { class: 'lock', role: 'status' });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') send(); if (e.key === 'Escape') toggle(false); });
  drawer = h('aside', { class: 'drawer', 'aria-label': 'Console', 'aria-hidden': 'true' },
    h('header', {}, h('h2', {}, 'Console'), h('a', { href: '#/console', class: 'btn', onclick: () => toggle(false) }, 'Full console'),
      h('button', { 'aria-label': 'Close console', onclick: () => toggle(false) }, '✕')),
    lockMsg, term, h('div', { class: 'cmdline' }, input, sendBtn));
  document.body.append(drawer);
  toggleBtn = $('#btnConsole');
  toggleBtn.addEventListener('click', () => toggle());
  app.log.slice(-400).forEach(line);
  app.on((t, e) => { if (t === 'log') line(e); if (t === 'state' || t === 'busy') updateLock(); });
  updateLock();
}

function line(e) {
  if (!term) return;
  const d = h('div', { class: { tx: 'tx', info: 'info', radio: 'radio' }[e.type] || '' }, h('span', { class: 'ts' }, ts(e.at) + ' '), (e.type === 'tx' ? '> ' : e.type === 'rx' ? '< ' : e.type === 'radio' ? '~ ' : '# ') + e.text);
  const stick = term.scrollTop + term.clientHeight >= term.scrollHeight - 30;
  term.append(d); while (term.childElementCount > 1500) term.firstChild.remove();
  if (stick) term.scrollTop = term.scrollHeight;
}

function updateLock() {
  const held = !app.conn && app.held?.live;
  const why = !app.conn && !held ? 'Not connected. Connect to a node to type commands.' : app.busy > 0 ? 'The app is running a step. Typing is paused until it finishes.' : '';
  input.disabled = sendBtn.disabled = !!why;
  input.placeholder = held ? 'Password or AT command' : 'AT command';
  lockMsg.textContent = why || (held ? 'Still connected, but the password was not accepted. You can type the password here and press Send. Once the node answers OK, press Connect on the page to carry on.' : '');
  lockMsg.classList.toggle('hidden', !lockMsg.textContent);
}

function send() {
  const link = app.conn || (app.held?.live ? app.held : null);
  const c = input.value.trim(); if (!c || !link || app.busy > 0) return;
  link.session.send(c); input.value = '';
}

export function toggle(open = !drawer.classList.contains('open')) {
  drawer.classList.toggle('open', open);
  drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
  document.body.classList.toggle('drawer-open', open);
  toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) { term.scrollTop = term.scrollHeight; if (!input.disabled) input.focus(); }
}
