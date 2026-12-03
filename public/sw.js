const CACHE = "zoz-pro-shell-v2";
const OFFLINE_URL = "/offline.html";
const SHELL = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/manifest.webmanifest",
  OFFLINE_URL,
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/icons/favicon-32.png",
];

// Precaching is best effort: one missing asset must not break the install step.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => null))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function isCacheable(response) {
  return Boolean(response) && response.ok && response.type === "basic";
}

async function cachePut(request, response) {
  if (!isCacheable(response)) return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response);
}

// Navigations: network first so the live shell wins, cached shell as fallback.
async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    await cachePut(request, response.clone());
    return response;
  } catch {
    return (
      (await caches.match(request)) ||
      (await caches.match("/")) ||
      (await caches.match(OFFLINE_URL)) ||
      Response.error()
    );
  }
}

// Other same-origin GETs: cache first, refresh in the background.
async function handleAsset(request) {
  const cached = await caches.match(request);
  if (cached) {
    fetch(request)
      .then((response) => cachePut(request, response))
      .catch(() => null);
    return cached;
  }
  try {
    const response = await fetch(request);
    await cachePut(request, response.clone());
    return response;
  } catch {
    return (await caches.match(OFFLINE_URL)) || Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Live data always goes to the network; the shell never fakes API responses.
  if (url.pathname.startsWith("/api/")) return;

  event.respondWith(request.mode === "navigate" ? handleNavigation(request) : handleAsset(request));
});
