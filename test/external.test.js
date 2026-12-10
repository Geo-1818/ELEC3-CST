import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { calculateRoute, geocodeAddress } from "../src/services/externalService.js";

test("geocode returns only mapped fields for resolved response", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    json: async () => [{ lat: "16.0430", lon: "120.3333", display_name: "Dagupan City, Pangasinan" }]
  }));
  const result = await geocodeAddress("Dagupan City, Pangasinan");
  assert.deepEqual(result, { latitude: 16.043, longitude: 120.3333, displayName: "Dagupan City, Pangasinan" });
});

test("geocode rejects when external API fails", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 503, json: async () => ({}) }));
  await assert.rejects(() => geocodeAddress("Unavailable address"), /503|unavailable/i);
});

test("concurrent Nominatim requests are spaced at least one second apart", async (t) => {
  const requestStartedAt = [];
  t.mock.method(globalThis, "fetch", async () => {
    requestStartedAt.push(Date.now());
    return {
      ok: true,
      status: 200,
      json: async () => [{ lat: "16.0430", lon: "120.3333", display_name: "Dagupan City, Pangasinan" }]
    };
  });

  await Promise.all([
    geocodeAddress("Rate limit test address one, Dagupan"),
    geocodeAddress("Rate limit test address two, Dagupan")
  ]);
  assert.equal(requestStartedAt.length, 2);
  assert.ok(requestStartedAt[1] - requestStartedAt[0] >= 1000);
});

test("route calculation maps distance and duration from a resolved response", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ code: "Ok", routes: [{ distance: 12500, duration: 1800 }] })
  }));
  assert.deepEqual(await calculateRoute(
    { latitude: 14.51, longitude: 121.01 },
    { latitude: 14.52, longitude: 121.02 }
  ), { distanceKm: 12.5, estimatedMinutes: 30 });
});

test("route calculation rejects a non-200 response", async (t) => {
  t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 502, json: async () => ({}) }));
  await assert.rejects(() => calculateRoute(
    { latitude: 15.51, longitude: 122.01 },
    { latitude: 15.52, longitude: 122.02 }
  ), /HTTP 502/);
});

test("route calculation rejects invalid coordinates without fetching", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("fetch should not be called");
  });
  await assert.rejects(() => calculateRoute(
    { latitude: "14.51", longitude: 121.01 },
    { latitude: 14.52, longitude: 121.02 }
  ), /Valid origin and destination coordinates/);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("route calculation returns the cached result on its second call", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ code: "Ok", routes: [{ distance: 4200, duration: 600 }] })
  }));
  const from = { latitude: 16.1234, longitude: 120.5678 };
  const to = { latitude: 16.2345, longitude: 120.6789 };
  const first = await calculateRoute(from, to);
  const second = await calculateRoute(from, to);
  assert.deepEqual(second, first);
  assert.equal(fetchMock.mock.callCount(), 1);
});
