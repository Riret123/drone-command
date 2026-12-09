// Launcher for the two modes. Simulation is fully offline; Real opens the board's command center.
import {CONTROLS_HELP} from './sim_app.js';

const el = id => document.getElementById(id);
const help = el('help');
for (const line of CONTROLS_HELP) { const li = document.createElement('li'); li.textContent = line; help.append(li); }
const status = el('status');

try { const saved = localStorage.getItem('drone.board'); if (saved) el('board').value = saved; } catch {}
// Remember the simulator choices between launches (per-device convenience only).
const CHOICES = ['mode', 'world', 'platform', 'quality'];
try { for (const id of CHOICES) { const v = localStorage.getItem('drone.' + id); if (v && [...el(id).options].some(o => o.value === v)) el(id).value = v; } } catch {}

async function vrSupported() {
  try { return !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-vr')); } catch { return false; }
}
vrSupported().then(ok => {
  const view = el('view');
  if (!ok) { view.value = 'flat'; view.querySelector('option[value="vr"]').textContent = 'VR headset (not available here)'; }
});

let running = null;
el('startSim').onclick = async () => {
  if (running) return;
  status.textContent = 'Loading…';
  const wantVr = el('view').value === 'vr';
  try { for (const id of CHOICES) localStorage.setItem('drone.' + id, el(id).value); } catch {}
  try {
    const {startSim} = await import('./sim_app.js');
    running = await startSim({
      container: el('stage'), world: el('world').value, mode: el('mode').value, platform: el('platform').value, quality: el('quality').value, xr: wantVr,
      onExit: () => { running = null; el('menu').hidden = false; status.textContent = ''; },
      onStatus: () => {}
    });
    el('menu').hidden = !wantVr;   // flat preview covers the page; VR leaves the menu for when the session ends
    status.textContent = '';
  } catch (e) {
    running = null; status.textContent = 'Could not start: ' + (e && e.message ? e.message : e);
  }
};
addEventListener('keydown', e => { if (e.code === 'Escape' && running) running.stop(); });

el('openReal').onclick = () => {
  let url = el('board').value.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { localStorage.setItem('drone.board', url); } catch {}
  location.href = url;
};

if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('./sim_sw.js').catch(() => {});
