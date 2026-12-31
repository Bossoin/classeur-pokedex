// Garde l'appli dans le téléphone pour qu'elle s'ouvre même sans réseau.
// Fichiers de l'appli : réseau d'abord (en revérifiant toujours auprès du serveur, pour recevoir
// tout de suite chaque nouvelle version), copie locale seulement si hors ligne.
// Images (illustrations, cartes) : copie locale d'abord, réseau sinon.
const APP = 'classeur-app-v2', IMG = 'classeur-img-v1';
const FILES = ['./', 'index.html', 'print.html', 'css/mobile.css', 'js/mobile.js', 'js/lineart.js', 'data/pokedex.js', 'data/types.js', 'manifest.webmanifest',
  'assets/polices/polices.css', 'assets/icones/icon-192.png', 'assets/icones/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(APP).then(c => Promise.all(FILES.map(f => c.add(new Request(f, { cache: 'reload' })).catch(() => {}))))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('classeur-app-') && k !== APP).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (u.origin === location.origin) {
    e.respondWith(fetch(r, { cache: 'no-cache' }).then(res => { const copy = res.clone(); caches.open(APP).then(c => c.put(r, copy)); return res; })
      .catch(() => caches.match(r, { ignoreSearch: true })));
  } else if (/raw\.githubusercontent\.com|assets\.tcgdex\.net/.test(u.host)) {
    e.respondWith(caches.match(r).then(hit => hit || fetch(r).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(IMG).then(c => c.put(r, copy)); }
      return res;
    })));
  }
});
