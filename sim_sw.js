// Offline cache for the simulator shell. Only same-origin GET requests for listed files are cached.
const CACHE = 'drone-command-v4-game';
const FILES = ["./index.html", "./menu.js", "./sim_app.js", "./sim_core.mjs", "./world.js", "./mission.mjs", "./icon-192.png", "./icon-512.png", "./hud_model.mjs", "./hud_view.js", "./vendor/three/three.module.min.js", "./", "./manifest.webmanifest", "./icon.svg"];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('drone-command-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== self.location.origin) return;
  const scope = self.registration.scope;
  if (!u.href.startsWith(scope)) return;
  const rel = './' + u.href.slice(scope.length).split('?')[0].split('#')[0];
  if (!FILES.includes(rel)) return;
  e.respondWith(caches.match(rel).then(hit => hit || fetch(r)));
});
