import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { openDatabase, initializeSchema } from "../src/db/database.js";
import { createApp } from "../src/app.js";

let db;
let server;
let baseUrl;

before(async () => {
  process.env.JWT_SECRET = "test-only-secret-with-enough-length";
  process.env.XENDIT_WEBHOOK_TOKEN = "test-webhook-token";
  db = openDatabase(":memory:");
  initializeSchema(db);
  db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Test Customer", "customer@test.local", bcrypt.hashSync("TestPass123!", 10), "customer");
  db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Test Admin", "admin@test.local", bcrypt.hashSync("TestPass123!", 10), "admin");
  const supplierUserId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Test Supplier", "supplier@test.local", bcrypt.hashSync("TestPass123!", 10), "supplier").lastInsertRowid);
  const supplierId = Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(supplierUserId, "Test Supplier").lastInsertRowid);
  db.prepare("INSERT INTO categories (name) VALUES ('Test Fish')").run();
  const categoryId = 1;
  const productId = Number(db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
    .run(supplierId, categoryId, "Test Bangus", 150).lastInsertRowid);
  db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,?)").run(productId, 20);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address,subtotal,delivery_fee,total) VALUES (?,?,?,?,?,?)")
    .run(1, supplierId, "Test Address", 300, 50, 350).lastInsertRowid);
  db.prepare("INSERT INTO payments (order_id,provider_reference,amount,status) VALUES (?,?,?,?)")
    .run(orderId, "TEST-WEBHOOK-1", 350, "pending");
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

test("public registration cannot create an administrator", async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Public User", email: "public@test.local", password: "TestPass123!", role: "admin" })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.user.role, "customer");
});

test("login returns a usable token", async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "customer@test.local", password: "TestPass123!" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(typeof body.token, "string");
});

test("protected route rejects missing authentication", async () => {
  const response = await fetch(`${baseUrl}/api/users`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "UNAUTHORIZED");
});

test("protected route rejects invalid JWT", async () => {
  const response = await fetch(`${baseUrl}/api/users`, {
    headers: { Authorization: "Bearer invalid.token.value" }
  });
  assert.equal(response.status, 401);
});

test("customer cannot access administrator routes", async () => {
  const token = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/users`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(response.status, 403);
});

test("expired JWT is rejected", async () => {
  const token = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET, { expiresIn: -1 });
  const response = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(response.status, 401);
});

test("payment webhook rejects an invalid signature", async () => {
  const response = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-xendit-signature": "wrong" },
    body: JSON.stringify({ reference: "TEST-WEBHOOK-1", status: "paid", amount: 350 })
  });
  assert.equal(response.status, 401);
});

test("payment webhook rejects an incorrect amount", async () => {
  const response = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-xendit-signature": "test-webhook-token" },
    body: JSON.stringify({ reference: "TEST-WEBHOOK-1", status: "paid", amount: 1 })
  });
  assert.equal(response.status, 400);
});

test("payment webhook processes and then tolerates duplicate paid events", async () => {
  const options = {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-xendit-signature": "test-webhook-token" },
    body: JSON.stringify({ reference: "TEST-WEBHOOK-1", status: "paid", amount: 350 })
  };
  const first = await fetch(`${baseUrl}/api/payments/webhook`, options);
  assert.equal(first.status, 200);
  const second = await fetch(`${baseUrl}/api/payments/webhook`, options);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).duplicate, true);
});

test("online payment status requires administrator authentication", async () => {
  const unauthenticated = await fetch(`${baseUrl}/api/payments/online/status`);
  assert.equal(unauthenticated.status, 401);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const unauthorized = await fetch(`${baseUrl}/api/payments/online/status`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal(unauthorized.status, 403);
});

test("online payment status reports missing provider configuration", async () => {
  const previousKey = process.env.XENDIT_SECRET_KEY;
  const previousToken = process.env.XENDIT_WEBHOOK_TOKEN;
  delete process.env.XENDIT_SECRET_KEY;
  process.env.XENDIT_WEBHOOK_TOKEN = "test-webhook-token";
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/payments/online/status`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.provider, "Xendit");
  assert.equal(body.configured, false);
  assert.equal(body.webhookConfigured, true);
  process.env.XENDIT_SECRET_KEY = previousKey;
  process.env.XENDIT_WEBHOOK_TOKEN = previousToken;
});

test("online payment records are paginated and administrator-only", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/payments/online?page=1&limit=10`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Array.isArray(body.records));
  assert.equal(body.pagination.page, 1);
  assert.equal(body.records[0].amount, 350);
});

test("payment request reports missing Xendit configuration", async () => {
  const previousKey = process.env.XENDIT_SECRET_KEY;
  delete process.env.XENDIT_SECRET_KEY;
  db.prepare("UPDATE payments SET status='pending',provider_reference=NULL,checkout_url=NULL WHERE order_id=1").run();
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/payments/1/request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "PAYMENT_NOT_CONFIGURED");
  process.env.XENDIT_SECRET_KEY = previousKey;
});

test("customer can only see own deliveries", async () => {
  db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?, 'pending')").run(1);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/deliveries`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal(response.status, 200);
  const deliveries = await response.json();
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].delivery_address, "Test Address");
});

test("rider cannot view deliveries assigned to another rider", async () => {
  const riderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Other Rider", "other-rider@test.local", bcrypt.hashSync("TestPass123!", 10), "delivery").lastInsertRowid);
  db.prepare("UPDATE deliveries SET personnel_id=? WHERE order_id=1").run(riderId);
  const riderToken = jwt.sign({ id: 3, role: "delivery" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/deliveries`, {
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).length, 0);
});

test("architecture routes return 200", async () => {
  const regular = await fetch(`${baseUrl}/architecture`);
  const trailing = await fetch(`${baseUrl}/architecture/`);
  assert.equal(regular.status, 200);
  assert.equal(trailing.status, 200);
});

test("comparison route and screenshot references are available", async () => {
  const response = await fetch(`${baseUrl}/compare`);
  assert.equal(response.status, 200);
  const names = [
    "ai-slop-desktop.png",
    "engineered-desktop.png",
    "ai-slop-mobile.png",
    "engineered-mobile.png",
    "ai-slop-order-workflow.png",
    "engineered-order-workflow.png"
  ];
  for (const name of names) {
    const image = await fetch(`${baseUrl}/screenshots/ai-comparison/${name}`);
    assert.equal(image.status, 200, name);
  }
});

test("AI slop implementation files are not served by the app", async () => {
  const response = await fetch(`${baseUrl}/ai-slop/index.html`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Route not found", code: "NOT_FOUND" });
});

test("customer can create an order and receives 201", async (t) => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    if (String(input).startsWith("http://127.0.0.1")) return realFetch(input, options);
    return {
      ok: true,
      status: 200,
      json: async () => [{ lat: "14.5", lon: "121.0", display_name: "Test delivery address" }]
    };
  });
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ productId: 1, quantity: 1 }], deliveryAddress: "Unique API Test Address" })
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, "pending");
});

test("administrator can create a product and receives 201", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/products`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ supplierId: 1, categoryId: 1, name: "API Created Product", price: 180, quantity: 4 })
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).name, "API Created Product");
});

test("administrator can update a product and receives 200", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/products/1`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ price: 160 })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).price, 160);
});

test("missing order returns 404 JSON", async () => {
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/orders/999999`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, "NOT_FOUND");
});

test("invalid product payload returns 400", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/products`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ supplierId: 1, categoryId: 1, price: 100 })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "VALIDATION_ERROR");
});

test("order report downloads as CSV for an administrator", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/reports/orders.csv`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/csv/);
  assert.match(response.headers.get("content-disposition"), /orders\.csv/);
  const body = await response.text();
  assert.match(body, /customer_id/);
  assert.equal(await readFile(path.resolve("exports", "orders.csv"), "utf8"), body);
});
