// Run the parity suite against the built single file, opened from disk (file://).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'tests/ui/*.test.js'], { cwd: root, stdio: 'inherit',
  env: { ...process.env, APP_URL: pathToFileURL(path.join(root, 'dist/index.html')).href } });
process.exit(r.status);
