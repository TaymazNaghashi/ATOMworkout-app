/* Offline support: the app shell (and the exercise library) is cached; GitHub API calls always go to the network.
   The shell is cached under the same ?v= URLs index.html asks for, so a first visit downloads each file once. */
const VERSION = "workout-5ddea300d7";              // stamped by web/tools/publish.py (a hash of the build)
const V = "?v=5ddea300d7";
const SHELL = ["./", "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "db.json",
  ...["kit.css", "app.css"].map((f) => f + V),
  ...["kit.js", "docsync.js", "progress.js", "engine.js", "api.js", "plates.js", "dnd.js", "timers.js", "app.js", "workout.js", "body.js"].map((f) => f + V)];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.hostname === "api.github.com" || url.origin !== location.origin) return;   // never cache data
  // network first, so a new deploy shows up right away; the cache covers offline. Only good answers are kept.
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((res) => {
    if (res.ok && res.type === "basic") { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(async () => {
    const hit = await caches.match(e.request) || await caches.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    // only a page load falls back to the app shell; a missing script or db.json fails as itself
    if (e.request.mode === "navigate") return (await caches.match("index.html")) || Response.error();
    return Response.error();
  }));
});

/* tapping a timer notification brings the app back */
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) return c.focus();
    return self.clients.openWindow ? self.clients.openWindow("./") : null;
  }));
});
