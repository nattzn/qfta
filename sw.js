const CACHE_PREFIX = "qr-file-transfer-";
const FALLBACK_ASSETS = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg"];

async function loadPrecacheSpec() {
  try {
    const res = await fetch("./precache-manifest.json", { cache: "no-store" });
    if (!res.ok) {
      return { version: "fallback-v1", assets: FALLBACK_ASSETS };
    }
    const parsed = await res.json();
    const version =
      typeof parsed.version === "string" && parsed.version.length > 0
        ? parsed.version
        : "fallback-v1";
    const assets = Array.isArray(parsed.assets)
      ? parsed.assets.filter((item) => typeof item === "string")
      : FALLBACK_ASSETS;
    return { version, assets };
  } catch {
    return { version: "fallback-v1", assets: FALLBACK_ASSETS };
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const { version, assets } = await loadPrecacheSpec();
      const cacheName = `${CACHE_PREFIX}${version}`;
      const cache = await caches.open(cacheName);
      await cache.addAll(assets);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const { version } = await loadPrecacheSpec();
      const expectedCache = `${CACHE_PREFIX}${version}`;
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== expectedCache)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Do not intercept precache-manifest fetches when checking updates
  if (url.pathname.endsWith("/precache-manifest.json")) {
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) {
        return cached;
      }

      try {
        const networkResponse = await fetch(request);
        if (networkResponse.ok && networkResponse.type === "basic") {
          const keys = await caches.keys();
          const activeKey = keys.find((k) => k.startsWith(CACHE_PREFIX));
          if (activeKey) {
            const cache = await caches.open(activeKey);
            await cache.put(request, networkResponse.clone());
          }
        }
        return networkResponse;
      } catch {
        if (request.mode === "navigate") {
          const fallback = await caches.match("./index.html");
          if (fallback) {
            return fallback;
          }
        }
        return Response.error();
      }
    })(),
  );
});
