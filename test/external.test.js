import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { geocodeAddress } from "../src/services/externalService.js";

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
