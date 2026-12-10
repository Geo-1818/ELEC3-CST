import { test, before, after } from "node:test";
import assert from "node:assert/strict";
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
