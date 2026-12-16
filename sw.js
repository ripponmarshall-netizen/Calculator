"use strict";

// Bump this on each deploy to bust the cache
const CACHE = "ns-calculator-v59";
const FONT_CACHE = "ns-fonts-v2";
// The app's compiled code, kept by index.html (its loader). It names its
// own entries by a hash of the sources, so it outlives cache bumps here.
const COMPILED_CACHE = "nsc-compiled";
// Pinned CDN files. Their URLs name their version, so they never change:
// they're kept across cache bumps and downloaded once per device.
const CDN_CACHE = "nsc-cdn";
// How long a launch waits for the network's copy of the page before it
// opens the saved one instead (see the fetch handler).
const SLOW_MS = 1200;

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
  "./reminders.jsx",
  "./app.jsx",
  "./logo.svg",
  "./icon-192.svg",
  "./icon-512.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
  "./vendor/react.production.min.js",
  "./vendor/react-dom.production.min.js",
  "./app.compiled.json",
];

// Babel, at a pinned version, for the times index.html has to compile the
// app itself (see its loader). Precached so that works offline too.
const CDN_ASSETS = ["https://unpkg.com/@babel/standalone@7.29.0/babel.min.js"];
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
          // Only what this device doesn't have yet.
          caches.open(CDN_CACHE).then((cdn) =>
            Promise.all(CDN_ASSETS.map((u) => cdn.match(u))).then((hits) =>
              precache(
                cdn,
                CDN_ASSETS.filter((u, i) => !hits[i]),
                { mode: "cors", credentials: "omit" },
              ),
            ),
          ),
        ]),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    Promise.all([
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter(
                (k) =>
                  ![CACHE, FONT_CACHE, COMPILED_CACHE, CDN_CACHE].includes(k),
              )
              .map((k) => caches.delete(k)),
          ),
        ),
      // Start fetching the page while this worker is still waking up,
      // rather than after: it saves the worker's start-up time on every
      // launch that goes to the network.
      self.registration.navigationPreload
        ? self.registration.navigationPreload.enable().catch(() => {})
        : null,
    ]).then(() => self.clients.claim()),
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
  // But a launch doesn't wait on a slow or half-dead connection (a station
  // with one bar): after SLOW_MS it opens the saved copy, and the network's
  // copy, if it comes, replaces the saved one for next time.
  const isGuide = url.pathname.endsWith("/welcome.html");
  // The app's code compiled ahead of time (index.html reads it only after
  // an update): the newest copy, which the Compile workflow commits just
  // after a merge, not one saved by an install a minute earlier.
  const isCompiled = url.pathname.endsWith("/app.compiled.json");
  if (
    url.origin === self.location.origin &&
    (isGuide ||
      isCompiled ||
      url.pathname.endsWith("/index.html") ||
      url.pathname.endsWith("/"))
  ) {
    const key = isGuide
      ? "./welcome.html"
      : isCompiled
        ? "./app.compiled.json"
        : "./index.html";
    const saved = () =>
      caches
        .match(e.request, { ignoreSearch: isGuide })
        .then((cached) => cached || caches.match(key));
    const network = Promise.resolve(e.preloadResponse)
      .then((preloaded) => preloaded || fetch(e.request))
      .then((response) => {
        // Only a good page replaces the cached shell; a 404/5xx would
        // otherwise be what opens next time the phone is offline.
        if (response.ok) {
          const copy = response.clone();
          return caches
            .open(CACHE)
            .then((cache) => cache.put(key, copy))
            .then(() => response);
        }
        return response;
      });
    // Keep the worker alive until the network's copy is saved, even when
    // the saved copy has already been shown.
    e.waitUntil(network.catch(() => {}));
    e.respondWith(
      new Promise((resolve) => {
        let answered = false;
        const answer = (res) => {
          if (res && !answered) {
            answered = true;
            resolve(res);
          }
        };
        const timer = setTimeout(() => saved().then(answer), SLOW_MS);
        network.then(answer, () => {
          clearTimeout(timer);
          saved().then((cached) => answer(cached || Response.error()));
        });
      }),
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
            caches
              .open(isCdn ? CDN_CACHE : CACHE)
              .then((c) => c.put(e.request, clone));
          }
          return res;
        })
        .catch(() => cached);
    }),
  );
});

// Shift reminders (reminders.jsx, neon/reminders): show what the sender
// pushed. Every push has to show a notification (the subscription
// promises to), so one that can't be read still shows something.
self.addEventListener("push", (e) => {
  let d = {};
  try {
    d = (e.data && e.data.json()) || {};
  } catch {
    d = {};
  }
  const title =
    typeof d.title === "string" && d.title ? d.title : "Shift reminder";
  e.waitUntil(
    self.registration.showNotification(title, {
      body: typeof d.body === "string" ? d.body : "",
      tag: typeof d.tag === "string" ? d.tag : undefined,
      icon: "./icon-192.png",
      data: { url: "./" },
    }),
  );
});

// Tapping one opens the app, or brings it forward if it's already open.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const scope = self.registration.scope;
  e.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        const open = list.find((c) => c.url.startsWith(scope) && "focus" in c);
        if (open) return open.focus();
        return self.clients.openWindow
          ? self.clients.openWindow(scope)
          : undefined;
      }),
  );
});
