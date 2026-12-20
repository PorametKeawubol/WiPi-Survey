import { readdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const files = [
  '/',
  ...(await readdir('dist', { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name !== 'sw.js')
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').replace(/^dist/, '')),
]
await writeFile(
  'dist/sw.js',
  `
const cacheName = 'wipi-${randomUUID()}';
const shell = ${JSON.stringify(files)};
self.addEventListener('install', event => event.waitUntil(
  caches.open(cacheName).then(cache => cache.addAll(shell))
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('wipi-') && k !== cacheName).map(k => caches.delete(k))))
));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !shell.includes(url.pathname)) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    if (event.request.mode === 'navigate') {
      try { return await fetch(event.request) } catch { return cache.match('/') }
    }
    return await cache.match(url.pathname) || fetch(event.request);
  }));
});
`,
)
