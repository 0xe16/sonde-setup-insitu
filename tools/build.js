// Build the single-file app: dist/index.html with every script, style and image inlined, so it works when opened
// straight from disk (file://), from GitHub Pages, and offline (dist/sw.js caches it on http/https only).
// No dependencies: a small module joiner for this project's own ES modules (static and relative dynamic imports).
//   node tools/build.js            -> dist/index.html, dist/sw.js
//   node tools/build.js --kit      -> also tests/.kit.js (pretend Bluetooth + simulator, for testing the built file)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = p => path.relative(ROOT, p).split(path.sep).join('/');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MIME = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const dataUri = p => 'data:' + MIME[path.extname(p)] + ';base64,' + fs.readFileSync(path.join(ROOT, p)).toString('base64');

// ---- module joiner ----
function bundle(entries) {
  const mods = new Map(), exportsOf = new Map(), wanted = [];
  const visit = (file, chain = []) => {
    const id = rel(file);
    if (chain.includes(id)) throw new Error('Import cycle: ' + [...chain, id].join(' -> '));
    if (mods.has(id)) return id;
    mods.set(id, null);
    let src = fs.readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    const dep = spec => visit(path.resolve(dir, spec), [...chain, id]);
    const exportsList = [];
    // import ... from './x.js'  (single or multi-line)
    src = src.replace(/^import\s+([\s\S]*?)\s+from\s+'(\.{1,2}\/[^']+)';?/gm, (_, what, spec) => {
      const d = JSON.stringify(dep(spec)), parts = [];
      what = what.trim();
      const ns = /^\*\s+as\s+(\w+)$/.exec(what);
      if (ns) return 'const ' + ns[1] + ' = __import(' + d + ');';
      const m = /^(\w+)?\s*,?\s*(\{[\s\S]*\})?$/.exec(what);
      if (!m) throw new Error(id + ': cannot read import "' + what + '"');
      if (m[1]) parts.push('const ' + m[1] + ' = __import(' + d + ').default;');
      if (m[2]) {
        parts.push('const ' + m[2].replace(/\s+as\s+/g, ': ') + ' = __import(' + d + ');');
        for (const n of m[2].slice(1, -1).split(',').map(x => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)) wanted.push([id, JSON.parse(d), n]);
      }
      return parts.join(' ');
    });
    src = src.replace(/^import\s+'(\.{1,2}\/[^']+)';?/gm, (_, spec) => '__import(' + JSON.stringify(dep(spec)) + ');');
    if (/^import\s/m.test(src)) throw new Error(id + ': unhandled import');
    // relative dynamic imports
    // (evaluated later, at run time, so they may point back up the chain: visited after this module)
    const later = [];
    src = src.replace(/\bimport\(\s*'(\.{1,2}\/[^']+)'\s*\)/g, (_, spec) => { const f = path.resolve(dir, spec); later.push(f); return 'Promise.resolve(__import(' + JSON.stringify(rel(f)) + '))'; });
    // exports
    src = src.replace(/^export\s+default\s+/m, '__exports.default = ');
    src = src.replace(/^export\s+(async\s+function|function|class|const|let|var)\s+([\w$]+)/gm, (_, kw, name) => { exportsList.push(name); return kw + ' ' + name; });
    if (/^export\s/m.test(src)) throw new Error(id + ': unhandled export');
    exportsOf.set(id, exportsList);
    const tail = exportsList.map(n => '__exports.' + n + ' = ' + n + ';').join(' ');
    mods.set(id, 'function (__exports) {\n' + src + '\n' + tail + '\n}');
    for (const f of later) visit(f);
    return id;
  };
  const ids = entries.map(e => visit(path.join(ROOT, e)));
  // Every imported name must be exported (catches "export const A = 1, B = 2", which this joiner reads as A only).
  for (const [from, to, n] of wanted) if (!exportsOf.get(to).includes(n)) throw new Error(from + ' imports ' + n + ' from ' + to + ', which does not export it (one export per declaration, please)');
  const defs = [...mods].map(([id, f]) => JSON.stringify(id) + ': ' + f).join(',\n');
  return '(function () {\n"use strict";\nconst __mods = {\n' + defs + '\n}, __cache = {};\n' +
    'function __import(id) { if (__cache[id]) return __cache[id]; const e = __cache[id] = {}; __mods[id](e); return e; }\n' +
    'return __import;\n})()' + '\u0000' + ids.join(',');
}
const safeScript = js => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

function buildApp() {
  const [loader, ids] = bundle(['js/main.js']).split('\u0000');
  let js = 'var __import = ' + loader + ';\n__import(' + JSON.stringify(ids) + ');';
  js = js.replace(/'img\/([\w.-]+)'/g, (m, f) => fs.existsSync(path.join(ROOT, 'img', f)) ? "'" + dataUri('img/' + f) + "'" : m);
  let css = read('css/app.css').replace(/url\((['"]?)(\.\.\/)?img\/([\w.-]+)\1\)/g, (_, q, up, f) => 'url(' + dataUri('img/' + f) + ')');
  let html = read('index.html');
  html = html.replace(/<link rel="stylesheet" href="css\/app.css">/, () => '<style>\n' + css + '\n</style>');
  html = html.replace(/(src|href)="img\/([\w.-]+)"/g, (_, a, f) => a + '="' + dataUri('img/' + f) + '"');
  html = html.replace(/<script type="module" src="js\/main.js"><\/script>/, () => '<script>\n' + safeScript(js) + '\n</script>');
  if (/src="js\/|href="css\//.test(html)) throw new Error('index.html still links a source file');
  const version = crypto.createHash('sha256').update(html).digest('hex').slice(0, 12);
  html = html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n  <meta name="build" content="' + version + '">');
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'dist/index.html'), html);
  fs.writeFileSync(path.join(ROOT, 'dist/sw.js'), read('tools/sw-template.js').replace('__VERSION__', version));
  return { version, bytes: html.length };
}

// Test kit: pretend Bluetooth + simulator as a plain script (window.__FakeKit), for testing the built file.
function buildKit() {
  const [loader, ids] = bundle(['tests/fake-bluetooth.js', 'js/simulator.js']).split('\u0000');
  const [a, b] = ids.split(',');
  const js = 'var __kitImport = ' + loader + ';\nwindow.__FakeKit = Object.assign({}, __kitImport(' + JSON.stringify(a) + '), __kitImport(' + JSON.stringify(b) + '));';
  fs.writeFileSync(path.join(ROOT, 'tests/.kit.js'), js);
}

const r = buildApp();
if (process.argv.includes('--kit')) buildKit();
console.log('dist/index.html: ' + Math.round(r.bytes / 1024) + ' KB, build ' + r.version);
