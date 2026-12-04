// Small DOM helpers, the loading overlay, the problem panel and modals.
import { explain } from './diagnose.js';

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = el => { el.replaceChildren(); return el; };

export function toast(text, ms = 2600) {
  const t = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t); setTimeout(() => t.remove(), ms);
}

// Loading overlay for long operations. Returns {signal, update(text, fraction), note(text), close()}.
export function busy(title, { cancellable = true, estimate } = {}) {
  const ctl = new AbortController();
  const msg = h('p', { class: 'muted' }, 'Starting…');
  const bar = h('div', { class: 'bar indet' }, h('i'));
  const elapsed = h('span', {}, '0:00'), notes = h('div', { class: 'notes' });
  const cancel = cancellable ? h('button', { onclick: () => { cancel.disabled = true; cancel.textContent = 'Stopping…'; ctl.abort(); } }, 'Cancel') : null;
  const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('h2', {}, title), msg, bar,
    h('div', { class: 'meta' }, h('span', {}, 'Elapsed ', elapsed), h('span', {}, estimate ? 'Usually takes ' + estimate : '')),
    notes, cancel ? h('div', { style: { marginTop: '14px' } }, cancel) : null);
  const ov = h('div', { class: 'overlay' }, panel);
  document.getElementById('overlayRoot').append(ov);
  const t0 = Date.now();
  const tick = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); elapsed.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }, 500);
  return {
    signal: ctl.signal, panel,
    update(text, frac) {
      if (text) msg.textContent = text;
      if (typeof frac === 'number') { bar.classList.remove('indet'); bar.firstChild.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%'; }
      else if (frac === null) bar.classList.add('indet');
    },
    note(text) { notes.append(h('div', {}, '• ' + text)); notes.scrollTop = notes.scrollHeight; },
    close() { clearInterval(tick); ov.remove(); },
  };
}

// Plain-language problem panel from a diagnose.js code.
export function problem(codeOrErr, { onRetry, retryLabel = 'Try again', extra } = {}) {
  const code = typeof codeOrErr === 'string' ? codeOrErr : codeOrErr?.code;
  const detail = typeof codeOrErr === 'string' ? '' : (codeOrErr?.detail || codeOrErr?.message || '');
  const raw = typeof codeOrErr === 'object' && codeOrErr?.raw ? codeOrErr.raw.join('\n') : '';
  const r = explain(code, detail);
  if (r.code === 'CANCELLED') return h('div', { class: 'note' }, 'Stopped. Nothing else was sent to the node.');
  return h('div', { class: 'problem', role: 'alert' },
    h('h3', {}, r.title), h('p', {}, r.plain),
    r.checks.length ? h('div', { class: 'first-fix' }, h('strong', {}, 'Try this first'), h('p', {}, r.checks[0])) : null,
    r.checks.length > 1 ? h('details', { class: 'more-fixes' }, h('summary', {}, 'If that does not help (' + (r.checks.length - 1) + ' more)'),
      h('ol', {}, r.checks.slice(1).map(c => h('li', {}, c)))) : null,
    extra || null,
    (detail || raw) ? h('details', {}, h('summary', {}, 'Technical details'), h('pre', {}, 'Code: ' + r.code + '\n' + detail + (raw ? '\n\nNode output:\n' + raw : ''))) : null,
    h('div', { class: 'row' }, onRetry ? h('button', { class: 'primary', onclick: onRetry }, retryLabel) : null,
      h('a', { class: 'btn', href: '#/console' }, 'Open AT console')));
}

export function modal(title, body, actions, { dismissable = true } = {}) {
  return new Promise(res => {
    const close = v => { ov.remove(); res(v); };
    const ov = h('div', { class: 'overlay', onclick: e => { if (dismissable && e.target === ov) close(null); } },
      h('div', { class: 'panel wide', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', {}, title), body,
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '16px' } },
          actions.map(a => h('button', { class: a.class || '', onclick: () => close(a.value) }, a.label)))));
    document.getElementById('overlayRoot').append(ov);
    ov.querySelector('button:last-child')?.focus();
  });
}
export const confirmBox = (title, text, okLabel = 'Continue', danger = false) =>
  modal(title, h('p', {}, text), [{ label: 'Cancel', value: false }, { label: okLabel, value: true, class: danger ? 'danger solid' : 'primary' }]);

export function download(name, text, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
export const fmt = (v, d = 3) => Number.isFinite(v) ? String(+v.toFixed(d)) : 'n/a';
