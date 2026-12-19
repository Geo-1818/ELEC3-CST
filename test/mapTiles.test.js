import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { createMapTilesRouter } from "../src/routes/mapTiles.js";

async function startMapTilesServer() {
  const app = express();
  app.use("/api/map-tiles", createMapTilesRouter());
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({
      error: error.message,
      code: error.code || "INTERNAL_ERROR"
    });
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function request(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks)
      }));
    }).on("error", reject);
  });
}

test("map tile proxy requests public CARTO raster tiles", async (t) => {
  const previousApiKey = process.env.CARTO_API_KEY;
  delete process.env.CARTO_API_KEY;
  t.after(() => {
    if (previousApiKey === undefined) delete process.env.CARTO_API_KEY;
    else process.env.CARTO_API_KEY = previousApiKey;
  });

  const requestedUrls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requestedUrls.push(String(url));
    return new Response(Uint8Array.from([137, 80, 78, 71]), {
      status: 200,
      headers: { "Content-Type": "image/png" }
    });
  });

  const server = await startMapTilesServer();
  t.after(server.close);
  const response = await request(`${server.baseUrl}/api/map-tiles/13/4096/4096.png`);

  assert.equal(response.status, 200);
  assert.equal(response.headers["content-type"], "image/png");
  assert.deepEqual(requestedUrls, [
    "https://basemaps.cartocdn.com/light_all/13/4096/4096.png"
  ]);
});

test("map tile proxy adds a configured CARTO API key", async (t) => {
  const previousApiKey = process.env.CARTO_API_KEY;
  process.env.CARTO_API_KEY = " test-api-key ";
  t.after(() => {
    if (previousApiKey === undefined) delete process.env.CARTO_API_KEY;
    else process.env.CARTO_API_KEY = previousApiKey;
  });

  const requestedUrls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requestedUrls.push(String(url));
    return new Response(Uint8Array.from([137, 80, 78, 71]), {
      status: 200,
      headers: { "Content-Type": "image/png" }
    });
  });

  const server = await startMapTilesServer();
  t.after(server.close);
  await request(`${server.baseUrl}/api/map-tiles/13/4096/4096.png`);

  assert.deepEqual(requestedUrls, [
    "https://basemaps.cartocdn.com/light_all/13/4096/4096.png?api_key=test-api-key"
  ]);
});

test("map tile proxy rejects invalid coordinates without fetching", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("fetch should not be called");
  });
  const server = await startMapTilesServer();
  t.after(server.close);

  const response = await request(`${server.baseUrl}/api/map-tiles/21/0/0.png`);

  assert.equal(response.status, 400);
  assert.equal(JSON.parse(response.body.toString()).code, "VALIDATION_ERROR");
  assert.equal(fetchMock.mock.callCount(), 0);
});
