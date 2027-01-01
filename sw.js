/* 中级经济师备考系统 · 静态壳缓存（仅缓存前端静态资源，绝不拦截 Supabase API） */
'use strict';
const CACHE = 'economist-pro-v2';
const SHELL = ['./', './index.html', './styles.css', './app.js', './config.js', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (k.startsWith('economist-pro-') && k !== CACHE ? caches.delete(k) : null))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (!req || req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }
  // 跨域（Supabase Auth/DB、CDN）一律直连网络，绝不缓存
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js') || url.pathname.endsWith('/config.js')) return;

  // 网络优先 + 离线回退缓存，保证每次推代码都能快速拿到新版
  e.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok && res.status === 200) {
        const cp = res.clone();
        caches.open(CACHE).then((c) => c.put(req, cp)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || new Response('网络不可用，请联网后重试', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    })))
  );
});
