const CACHE_PREFIX = "qr-file-transfer-";
const FALLBACK_ASSETS = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg"];
const ESSENTIAL_SHELL_ASSETS = new Set(["./", "./index.html"]);

let installedCacheName = null;

async function loadPrecacheSpec() {
  try {
    const res = await fetch("./precache-manifest.json", { cache: "no-store" });
    if (!res.ok) {
      return { version: "fallback-v1", assets: FALLBACK_ASSETS, fromFallback: true };
    }
    const parsed = await res.json();
    const version =
      typeof parsed.version === "string" && parsed.version.length > 0
        ? parsed.version
        : "fallback-v1";
    const assets = Array.isArray(parsed.assets)
      ? parsed.assets.filter((item) => typeof item === "string")
      : FALLBACK_ASSETS;
    return { version, assets, fromFallback: false };
  } catch {
    return { version: "fallback-v1", assets: FALLBACK_ASSETS, fromFallback: true };
  }
}

async function precacheAssets(cache, assets) {
  const cachedUrls = new Set();
  const failedAssets = [];

  await Promise.all(
    assets.map(async (asset) => {
      try {
        const res = await fetch(asset, { cache: "no-cache" });
        if (!res.ok) {
          failedAssets.push(`${asset} (HTTP ${res.status})`);
          return;
        }
        await cache.put(asset, res);
        cachedUrls.add(asset);
      } catch (err) {
        failedAssets.push(`${asset} (${err instanceof Error ? err.message : String(err)})`);
      }
    }),
  );

  if (failedAssets.length > 0) {
    console.warn("[sw] Some precache assets failed:", failedAssets);
  }

  const expectsShell = assets.some((asset) => ESSENTIAL_SHELL_ASSETS.has(asset));
  const hasShell = Array.from(ESSENTIAL_SHELL_ASSETS).some((asset) => cachedUrls.has(asset));
  if (cachedUrls.size === 0 || (expectsShell && !hasShell)) {
    throw new Error("Precache failed: essential app shell could not be cached");
  }
}

async function openActiveCache() {
  if (installedCacheName) {
    return caches.open(installedCacheName);
  }
  const keys = await caches.keys();
  const activeKey = keys.find((k) => k.startsWith(CACHE_PREFIX));
  return activeKey ? caches.open(activeKey) : null;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const { version, assets } = await loadPrecacheSpec();
      const cacheName = `${CACHE_PREFIX}${version}`;
      const cache = await caches.open(cacheName);
      await precacheAssets(cache, assets);
      installedCacheName = cacheName;
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      let expectedCache = installedCacheName;
      if (!expectedCache) {
        const spec = await loadPrecacheSpec();
        if (!spec.fromFallback) {
          expectedCache = `${CACHE_PREFIX}${spec.version}`;
          installedCacheName = expectedCache;
        }
      }
      if (expectedCache) {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== expectedCache)
            .map((key) => caches.delete(key)),
        );
      }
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

  // Navigation requests use network-first so updated HTML/bundle references take effect immediately
  // when online, while falling back to cached app shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse.ok && networkResponse.type === "basic") {
            const cache = await openActiveCache();
            if (cache) {
              await cache.put(request, networkResponse.clone());
            }
          }
          return networkResponse;
        } catch {
          const cached = await caches.match(request);
          if (cached) {
            return cached;
          }
          const fallback = await caches.match("./index.html");
          if (fallback) {
            return fallback;
          }
          return Response.error();
        }
      })(),
    );
    return;
  }

  // Hashed build assets under /assets/ are immutable -> cache-first
  if (url.pathname.includes("/assets/")) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) {
          return cached;
        }
        try {
          const networkResponse = await fetch(request);
          if (networkResponse.ok && networkResponse.type === "basic") {
            const cache = await openActiveCache();
            if (cache) {
              await cache.put(request, networkResponse.clone());
            }
          }
          return networkResponse;
        } catch {
          return Response.error();
        }
      })(),
    );
    return;
  }

  // Other same-origin static files (manifest, icons, etc.) -> stale-while-revalidate
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      const networkUpdate = fetch(request)
        .then(async (networkResponse) => {
          if (networkResponse.ok && networkResponse.type === "basic") {
            const cache = await openActiveCache();
            if (cache) {
              await cache.put(request, networkResponse.clone());
            }
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cached) {
        if (typeof event.waitUntil === "function") {
          event.waitUntil(networkUpdate);
        }
        return cached;
      }

      const fresh = await networkUpdate;
      return fresh ?? Response.error();
    })(),
  );
});
