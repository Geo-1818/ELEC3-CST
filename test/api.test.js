import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, initializeSchema } from "../src/db/database.js";
import { createApp } from "../src/app.js";

let db;
let server;
let baseUrl;

before(async () => {
  db = openDatabase(":memory:");
  initializeSchema(db);
  db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Test Customer", "customer@test.local", "$2a$10$not-a-real-password", "customer");
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) db.close();
});

test("health endpoint succeeds", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});

test("registration validation returns 400", async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "", email: "", password: "x" })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "VALIDATION_ERROR");
});

test("unknown route returns 404 JSON", async () => {
  const response = await fetch(`${baseUrl}/api/not-a-resource`);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, "NOT_FOUND");
});
