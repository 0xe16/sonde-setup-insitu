// Entry point: load the views (each registers its route), then start the router.
import { start, BUILD as appBuild } from './app.js';
import { initDrawer } from './drawer.js';
import { BUILD as sessionBuild } from './session.js';
import { BUILD as workflowBuild } from './workflow.js';
import { BUILD as plannerBuild } from './planner.js';
import './views/home.js';
import './views/setup.js';
import './views/systems.js';
import './views/reset.js';
import './views/console.js';
import './views/help.js';
import './views/printguide.js';

// A browser can keep old copies of some files after an update. Mixed versions fail in confusing ways,
// so check that the core files share this build number and ask for a full reload if not.
const BUILD = 12;
const stale = [appBuild, sessionBuild, workflowBuild, plannerBuild].some(b => b !== BUILD);
if (stale) {
  const b = document.createElement('div');
  b.className = 'banner bad'; b.setAttribute('role', 'alert');
  b.textContent = 'Some files of this page are out of date (your browser kept old copies). Press Ctrl+Shift+R (Cmd+Shift+R on Mac) to reload it fully.';
  document.getElementById('banners').before(b);
}
start();
initDrawer();

// Offline copy on the hosted site. Only the built single file has a "build" tag, and only http(s) can use it.
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && document.querySelector('meta[name="build"]')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
