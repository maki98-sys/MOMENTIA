const CACHE_NAME = "momentia-guest-shell-v4";
const SHELL = ["/", "/index.html", "/styles.css", "/manifest.webmanifest", "/icon.svg", "/src/main.js", "/src/album-cleanup.js", "/src/api.js", "/src/invite.js", "/src/sha256.js"];
const SHELL_PATHS = new Set(SHELL);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Runtime configuration contains deployment-specific API/Firebase values.
  // Never serve a stale cached copy after an environment change.
  if (url.pathname === "/config.js") {
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match("/index.html")));
    return;
  }
  // Keep the shell available offline, but refresh it whenever the network works.
  // Cache-first here would pin old JavaScript after a deployment unless sw.js
  // itself changed for every asset release.
  if (SHELL_PATHS.has(url.pathname)) {
    event.respondWith(
      fetch(request).then(async response => {
        if (!response.ok) return (await caches.match(request)) || response;
        await caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
        return response;
      }).catch(async () => (await caches.match(request)) || Response.error())
    );
    return;
  }
  event.respondWith(fetch(request));
});
