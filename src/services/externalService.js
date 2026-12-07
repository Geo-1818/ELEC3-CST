const cache = new Map();
let nominatimQueue = Promise.resolve();
let lastNominatimStart = 0;

async function waitForNominatimSlot() {
  nominatimQueue = nominatimQueue.then(async () => {
    const wait = Math.max(0, 1000 - (Date.now() - lastNominatimStart));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    lastNominatimStart = Date.now();
  });
  return nominatimQueue;
}

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
}

function setCached(key, value) {
  cache.set(key, { value, expiresAt: Date.now() + 15 * 60 * 1000 });
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "User-Agent": "FishTrackerCaseStudy/1.0 (ELEC3 course project)", ...options.headers },
    signal: AbortSignal.timeout(5000)
  }).then((res) => res).catch((error) => {
    throw new Error(error.name === "TimeoutError" ? "External service timed out" : "External service is unavailable");
  }).finally(() => {});
  if (!response.ok) throw new Error(`External service returned HTTP ${response.status}`);
  return response.json();
}

export async function geocodeAddress(address) {
  if (typeof address !== "string" || address.trim().length < 5) throw new Error("A valid address is required");
  const key = `geocode:${address.trim().toLowerCase()}`;
  const cached = getCached(key);
  if (cached) return cached;
  await waitForNominatimSlot();
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.search = new URLSearchParams({ q: address, format: "json", limit: "1", countrycodes: "ph" });
  const data = await fetchJson(url);
  if (!Array.isArray(data) || data.length === 0) throw new Error("Address could not be geocoded");
  const result = { latitude: Number(data[0].lat), longitude: Number(data[0].lon), displayName: data[0].display_name };
  setCached(key, result);
  return result;
}

export async function calculateRoute(from, to) {
  if (![from?.latitude, from?.longitude, to?.latitude, to?.longitude].every(Number.isFinite)) {
    throw new Error("Valid origin and destination coordinates are required");
  }
  const key = `route:${from.latitude},${from.longitude}:${to.latitude},${to.longitude}`;
  const cached = getCached(key);
  if (cached) return cached;
  const url = `https://router.project-osrm.org/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}?overview=false`;
  const data = await fetchJson(url);
  if (data.code !== "Ok" || !data.routes?.length) throw new Error("Route could not be calculated");
  const route = {
    distanceKm: Math.round((data.routes[0].distance / 1000) * 100) / 100,
    estimatedMinutes: Math.ceil(data.routes[0].duration / 60)
  };
  setCached(key, route);
  return route;
}
