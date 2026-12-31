// Service worker: lets the website open without internet (see specs/004/spec.md).
// It always tries the network first, so a new version shows up right away.
// It only stores the app's own files. Your financial data is never in here.

const CACHE = "finance-wizard";
const FILES = [
  "./", "styles.css", "simulator.js", "cloud.js", "market.js", "app.js", "manifest.webmanifest",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"
];

// Save a copy of every file when the app is first opened
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(FILES.map((file) => new Request(file, { cache: "no-cache" })))));
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const isOurs = event.request.url.startsWith(self.registration.scope);
  if (event.request.method === "GET" && isOurs) event.respondWith(networkFirst(event.request.url));
});

async function networkFirst(url) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(url, { cache: "no-cache" });
    if (response.ok) await cache.put(url, response.clone());
    return response;
  } catch (error) {
    // No internet: use the saved copy
    return (await cache.match(url, { ignoreSearch: true })) ?? Response.error();
  }
}
