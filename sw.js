"use strict";

// Bump this on each deploy to bust the cache
const CACHE = "ns-calculator-v56";
const FONT_CACHE = "ns-fonts-v2";

// The app shell, plus the welcome guide (welcome.html) so About's link to it
// opens offline too; its screenshots are cached as they're viewed.
const ASSETS = [
  "./",
  "./index.html",
  "./welcome.html",
  "./manifest.json",
  "./styles.css",
  "./helpers.jsx",
  "./components.jsx",
  "./modals.jsx",
  "./templates.jsx",
  "./calendar.jsx",
  "./breakdown.jsx",
  "./summary.jsx",
  "./share.jsx",
  "./reconcile.jsx",
  "./ytd.jsx",
  "./snapshots.jsx",
  "./home.jsx",
  "./crewdoc.jsx",
  "./crew.jsx",
  "./cloud.jsx",
  "./account.jsx",
  "./app.jsx",
  "./logo.svg",
  "./icon-192.svg",
  "./icon-512.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
];

// React + Babel load from a CDN at pinned versions (see index.html). Without
// caching them the app can't start offline, so they are precached too.
const CDN_ASSETS = [
  "https://unpkg.com/react@18.3.1/umd/react.production.min.js",
  "https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js",
  "https://unpkg.com/@babel/standalone@7.29.0/babel.min.js",
];
const CDN_HOSTS = new Set(["unpkg.com"]);

// Cache each file on its own: cache.addAll() is all-or-nothing, so one
// failed download would otherwise leave nothing cached at all.
const precache = (cache, urls, init) =>
  Promise.all(
    urls.map((u) =>
      fetch(new Request(u, init))
        .then((res) => (res.ok ? cache.put(u, res) : null))
        .catch(() => null),
    ),
  );

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        Promise.all([
          // "reload" skips the browser's HTTP cache. Without it a deploy can
          // precache a stale copy of a file next to fresh ones, mixing old
          // and new code in one cache version.
          precache(cache, ASSETS, { cache: "reload" }),
          precache(cache, CDN_ASSETS, { mode: "cors", credentials: "omit" }),
        ]),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE && k !== FONT_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Sign-in and the online copy (Neon): straight to the network, never cached,
// and left to the browser so its sign-in cookie goes with each request.
const API_HOST = /\.neon\.tech$/;

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (API_HOST.test(url.hostname)) return;

  // Google Fonts: stale-while-revalidate
  if (
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    e.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(e.request).then((cached) => {
          const networkFetch = fetch(e.request)
            .then((response) => {
              cache.put(e.request, response.clone());
              return response;
            })
            .catch(() => cached);
          return cached || networkFetch;
        }),
      ),
    );
    return;
  }

  // Pages (the app shell and the welcome guide): network-first, so a fix to
  // either reaches phones on the next visit rather than after a cache bump.
  const isGuide = url.pathname.endsWith("/welcome.html");
  if (
    url.origin === self.location.origin &&
    (isGuide ||
      url.pathname.endsWith("/index.html") ||
      url.pathname.endsWith("/"))
  ) {
    e.respondWith(
      fetch(e.request)
        .then((response) => {
          // Only a good page replaces the cached shell; a 404/5xx would
          // otherwise be what opens next time the phone is offline.
          if (response.ok) {
            const copy = response.clone();
            const key = isGuide ? "./welcome.html" : "./index.html";
            caches.open(CACHE).then((cache) => cache.put(key, copy));
          }
          return response;
        })
        .catch(() =>
          caches
            .match(e.request, { ignoreSearch: isGuide })
            .then(
              (cached) =>
                cached ||
                caches.match(isGuide ? "./welcome.html" : "./index.html"),
            ),
        ),
    );
    return;
  }

  // App assets and pinned CDN scripts: cache-first, falling back to network
  const isCdn = CDN_HOSTS.has(url.hostname);
  e.respondWith(
    caches.match(e.request, { ignoreVary: true }).then((cached) => {
      if (cached) return cached;
      return fetch(e.request)
        .then((res) => {
          if (
            res &&
            res.status === 200 &&
            (url.origin === self.location.origin || isCdn)
          ) {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, clone));
          }
          return res;
        })
        .catch(() => cached);
    }),
  );
});
