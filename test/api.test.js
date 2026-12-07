import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, initializeSchema } from "../src/db/database.js";
import { createApp } from "../src/app.js";
import bcrypt from "bcryptjs";

let db;
let server;
let baseUrl;

before(async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "test-only-secret";
  db = openDatabase(":memory:");
  initializeSchema(db);
  db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Test Customer", "customer@test.local", bcrypt.hashSync("TestPass123!", 10), "customer");
  const customer = db.prepare("SELECT id FROM users WHERE email=?").get("customer@test.local");
  const supplierUser = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Test Supplier", "supplier@test.local", bcrypt.hashSync("TestPass123!", 10), "supplier");
  const supplier = db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(Number(supplierUser.lastInsertRowid), "Test Seafood");
  const category = db.prepare("INSERT INTO categories (name) VALUES (?)").run("Test Fish");
  const product = db.prepare("INSERT INTO products (supplier_id,category_id,name,unit,price) VALUES (?,?,?,?,?)")
    .run(Number(supplier.lastInsertRowid), Number(category.lastInsertRowid), "Bangus Test", "kg", 200);
  const order = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,order_code,delivery_address,total) VALUES (?,?,?,?,?,?)")
    .run(customer.id, Number(supplier.lastInsertRowid), "pending", "FSH-TEST01", "Dagupan Test", 200);
  db.prepare("INSERT INTO payments (order_id,provider_reference,amount,status) VALUES (?,?,?,?)")
    .run(Number(order.lastInsertRowid), "FSH-PAY-TEST", 200, "pending");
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

test("protected route returns 401", async () => {
  const response = await fetch(`${baseUrl}/api/orders`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "UNAUTHORIZED");
});

test("admin route denies customer with 403", async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "customer@test.local", password: "TestPass123!" })
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const response = await fetch(`${baseUrl}/api/users`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 403);
});

test("webhook missing token returns 401 and never changes state", async () => {
  delete process.env.XENDIT_WEBHOOK_TOKEN;
  const response = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ external_id: "missing", status: "PAID" })
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "UNAUTHORIZED");
});

test("webhook valid token marks paid and duplicate event is ignored", async () => {
  process.env.XENDIT_WEBHOOK_TOKEN = "test-callback-token";
  const event = { id: "evt-test-1", external_id: "FSH-PAY-TEST", status: "PAID" };
  const first = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-callback-token": "test-callback-token" },
    body: JSON.stringify(event)
  });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).status, "paid");
  const second = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-callback-token": "test-callback-token" },
    body: JSON.stringify(event)
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).duplicate, true);
});

test("webhook invalid token returns 401", async () => {
  process.env.XENDIT_WEBHOOK_TOKEN = "test-callback-token";
  const response = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-callback-token": "wrong-token" },
    body: JSON.stringify({ external_id: "FSH-PAY-TEST", status: "FAILED" })
  });
  assert.equal(response.status, 401);
});
