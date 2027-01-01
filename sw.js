/* 中级经济师备考系统 · 静态壳缓存（网络优先且绕过 HTTP 旧缓存，绝不拦截 Supabase API） */
'use strict';
const CACHE = 'economist-pro-v10';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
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

  // 网络优先 + 绕过浏览器 10 分钟 HTTP 旧缓存，确保 index/css/js 版本始终严格同步
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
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
