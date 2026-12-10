import { recordCallDuration } from "../middleware/logger.js";

const cache = new Map();
let nominatimQueue = Promise.resolve();
let lastNominatimRequestAt = 0;

function fetchNominatim(url) {
  const request = nominatimQueue.then(async () => {
    const waitMs = Math.max(0, 1000 - (Date.now() - lastNominatimRequestAt));
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    lastNominatimRequestAt = Date.now();
    return fetchJson(url);
  });
  nominatimQueue = request.then(() => undefined, () => undefined);
  return request;
}

async function fetchJson(url, options = {}) {
  const startedAt = Date.now();
  const label = `External API ${String(url)}`;
  // Network fetch and JSON parsing are asynchronous I/O; await keeps callers readable.
  return fetch(url, {
    ...options,
    headers: { "User-Agent": "FishTrackerCaseStudy/1.0 (ELEC3 course project)", ...options.headers },
    signal: AbortSignal.timeout(5000)
  }).then((response) => {
    if (!response.ok) throw new Error(`External service returned HTTP ${response.status}`);
    return response.json();
  }).catch((error) => {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("External service returned HTTP")) throw error;
    if (error instanceof Error && error.name === "TimeoutError") throw new Error("External service timed out");
    if (error instanceof SyntaxError) throw new Error("External service returned invalid JSON");
    throw new Error("External service is unavailable");
  }).finally(() => recordCallDuration(label, Date.now() - startedAt));
}

export async function geocodeAddress(address) {
  if (typeof address !== "string" || address.trim().length < 5) throw new Error("A valid address is required");
  const key = `geocode:${address.trim().toLowerCase()}`;
  if (cache.has(key)) return cache.get(key);
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.search = new URLSearchParams({ q: address, format: "json", limit: "1", countrycodes: "ph" });
  const data = await fetchNominatim(url);
  if (!Array.isArray(data) || data.length === 0) throw new Error("Address could not be geocoded");
  const result = { latitude: Number(data[0].lat), longitude: Number(data[0].lon), displayName: data[0].display_name };
  cache.set(key, result);
  return result;
}

export async function calculateRoute(from, to) {
  if (![from?.latitude, from?.longitude, to?.latitude, to?.longitude].every(Number.isFinite)) {
    throw new Error("Valid origin and destination coordinates are required");
  }
  const key = `route:${from.latitude},${from.longitude}:${to.latitude},${to.longitude}`;
  if (cache.has(key)) return cache.get(key);
  const url = `https://router.project-osrm.org/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}?overview=false`;
  const data = await fetchJson(url);
  if (data.code !== "Ok" || !data.routes?.length) throw new Error("Route could not be calculated");
  const route = {
    distanceKm: Math.round((data.routes[0].distance / 1000) * 100) / 100,
    estimatedMinutes: Math.ceil(data.routes[0].duration / 60)
  };
  cache.set(key, route);
  return route;
}
