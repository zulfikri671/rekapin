/**
 * REKAPIN — Service Worker (gas-pwa-github + gas-scale-turbo2)
 * Aset statis: cache dulu, segarkan di latar. Navigasi: jaringan dulu, cadangan offline.
 * API Google Apps Script TIDAK PERNAH di-cache di sini (data diurus lapisan SWR di app.js).
 * Naikkan VERSI setiap rilis agar perangkat memakai berkas terbaru.
 */
const VERSI = 'rekapin-v1.6.1';
const ASET = [
  './', './index.html', './manifest.json',
  './css/style.css?v=1.6.1', './js/config.js?v=1.6.1', './js/app.js?v=1.6.1', './js/ai-setup.js?v=1.6.1',
  './vendor/bootstrap.min.css?v=1.6.1', './vendor/bootstrap.bundle.min.js?v=1.6.1', './vendor/chart.umd.min.js?v=1.6.1',
  './vendor/bootstrap-icons/bootstrap-icons.min.css?v=1.6.1', './vendor/bootstrap-icons/fonts/bootstrap-icons.woff2',
  './vendor/fonts/plus-jakarta-sans-latin-400-normal.woff2', './vendor/fonts/plus-jakarta-sans-latin-500-normal.woff2',
  './vendor/fonts/plus-jakarta-sans-latin-600-normal.woff2', './vendor/fonts/plus-jakarta-sans-latin-700-normal.woff2',
  './vendor/fonts/plus-jakarta-sans-latin-800-normal.woff2',
  './img/logo.png', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
  './icons/apple-touch-icon.png', './icons/favicon-64.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSI).then(c => c.addAll(ASET)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSI).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;                                         // POST ke API: biarkan lewat
  if (/script\.google(usercontent)?\.com$/.test(url.hostname)) return;     // API GAS tidak pernah di-cache
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {                                            // halaman: jaringan dulu
    e.respondWith(fetch(req).then(r => { const salin = r.clone(); caches.open(VERSI).then(c => c.put('./index.html', salin)); return r; })
      .catch(() => caches.match('./index.html')));
    return;
  }
  e.respondWith(caches.match(req).then(hit => {                             // aset: cache dulu + segarkan di latar
    const jaringan = fetch(req).then(r => { if (r.ok) { const salin = r.clone(); caches.open(VERSI).then(c => c.put(req, salin)); } return r; }).catch(() => hit);
    return hit || jaringan;
  }));
});
