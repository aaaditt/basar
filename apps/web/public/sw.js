/*
 * Baseera service worker: the app opens with no connection at all.
 *
 *   pages (/, /plan, /indoor)  network-first, cached copy when offline
 *   /_next/static/*            cache-first (content-hashed, immutable)
 *   map tiles/styles/glyphs    stale-while-revalidate, capped
 *   routing API, /api/*        never cached: the app keeps its own offline data in IndexedDB
 *
 * When a page is cached, the scripts and styles it references are cached with it, so
 * every page works offline even if the user never opened it while online.
 */
const VERSION = "baseera-v3";
const PAGES = `${VERSION}-pages`, STATIC = `${VERSION}-static`, TILES = `${VERSION}-tiles`;
const SHELL = ["/", "/routes", "/plan", "/indoor", "/eyes", "/glasses", "/insights", "/maplibre/maplibre-gl-worker.mjs", "/manifest.webmanifest", "/icon.svg"];
const TILE_HOSTS = ["tiles.openfreemap.org"];
const MAX_TILES = 3000;

async function cacheWithAssets(url) {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) return;
  await (await caches.open(PAGES)).put(url, res.clone());
  if (!(res.headers.get("content-type") || "").includes("text/html")) return;
  const html = await res.text();
  const assets = [...new Set([...html.matchAll(/["'(](\/_next\/static\/[^"'()\s\\]+)/g)].map((m) => m[1]))];
  const cache = await caches.open(STATIC);
  await Promise.all(assets.map(async (a) => { if (!(await cache.match(a))) await cache.add(a).catch(() => {}); }));
}

async function precache(urls) {
  await Promise.all(urls.map((u) => cacheWithAssets(u).catch(() => {})));
}

self.addEventListener("install", (e) => {
  e.waitUntil(precache(SHELL).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!k.startsWith(VERSION)) await caches.delete(k);
    await self.clients.claim();
  })());
});

// The page can ask for extra URLs (e.g. assets it loaded before the worker took control).
self.addEventListener("message", (e) => {
  if (e.data?.type === "precache" && Array.isArray(e.data.urls)) {
    const same = e.data.urls.filter((u) => { try { return new URL(u, self.location.origin).origin === self.location.origin; } catch { return false; } });
    e.waitUntil(precache(same.map((u) => new URL(u, self.location.origin).pathname + new URL(u, self.location.origin).search)));
  }
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const ks = await cache.keys();
  for (let i = 0; i < ks.length - max; i++) await cache.delete(ks[i]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (TILE_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const cache = await caches.open(TILES);
      const hit = await cache.match(req);
      const net = fetch(req).then((res) => {
        if (res.ok) { cache.put(req, res.clone()); trim(TILES, MAX_TILES); }
        return res;
      }).catch(() => hit || Response.error());
      return hit || net;
    })());
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/maplibre/")) {
    e.respondWith((async () => {
      const cache = await caches.open(STATIC);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  if (req.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(PAGES)).put(url.pathname, res.clone());
        return res;
      } catch {
        const cache = await caches.open(PAGES);
        return (await cache.match(url.pathname)) || (await cache.match("/")) || Response.error();
      }
    })());
    return;
  }

  // RSC payloads for client navigations: try the network; offline, Next falls back to a
  // full navigation, which the branch above answers from cache.
});
