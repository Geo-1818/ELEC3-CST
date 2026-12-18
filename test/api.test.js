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

test("notifications are private to each user and can be marked read", async () => {
  db.prepare("DELETE FROM notifications").run();
  const customerNotificationId = Number(db.prepare(
    "INSERT INTO notifications (user_id,title,message) VALUES (?,?,?)"
  ).run(1, "Customer notice", "A customer-only notification").lastInsertRowid);
  const adminNotificationId = Number(db.prepare(
    "INSERT INTO notifications (user_id,title,message) VALUES (?,?,?)"
  ).run(2, "Admin notice", "An admin-only notification").lastInsertRowid);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const headers = { Authorization: `Bearer ${customerToken}` };

  const listResponse = await fetch(`${baseUrl}/api/notifications`, { headers });
  assert.equal(listResponse.status, 200);
  const list = await listResponse.json();
  assert.equal(list.unreadCount, 1);
  assert.deepEqual(list.notifications.map((notification) => notification.id), [customerNotificationId]);

  const crossUserResponse = await fetch(`${baseUrl}/api/notifications/${adminNotificationId}/read`, {
    method: "PATCH",
    headers
  });
  assert.equal(crossUserResponse.status, 404);

  const markResponse = await fetch(`${baseUrl}/api/notifications/${customerNotificationId}/read`, {
    method: "PATCH",
    headers
  });
  assert.equal(markResponse.status, 200);
  assert.equal((await markResponse.json()).read, 1);

  const secondNotificationId = Number(db.prepare(
    "INSERT INTO notifications (user_id,title,message) VALUES (?,?,?)"
  ).run(1, "Customer notice 2", "Another customer-only notification").lastInsertRowid);
  const markAllResponse = await fetch(`${baseUrl}/api/notifications/read-all`, {
    method: "PATCH",
    headers
  });
  assert.equal(markAllResponse.status, 200);
  assert.equal((await markAllResponse.json()).updated, 1);
  assert.equal(db.prepare("SELECT read FROM notifications WHERE id=?").get(secondNotificationId).read, 1);
  assert.equal(db.prepare("SELECT read FROM notifications WHERE id=?").get(adminNotificationId).read, 0);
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

test("administrator can create supplier and delivery rider accounts", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const options = {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" }
  };
  const supplierResponse = await fetch(`${baseUrl}/api/users`, {
    ...options,
    body: JSON.stringify({
      name: "New Supplier",
      email: "new-supplier@test.local",
      password: "SupplierPass123!",
      role: "supplier",
      businessName: "North Shore Seafood",
      address: "Dagupan City",
      phone: "09170000000"
    })
  });
  assert.equal(supplierResponse.status, 201);
  const supplier = await supplierResponse.json();
  assert.equal(supplier.role, "supplier");
  assert.equal(db.prepare("SELECT business_name FROM suppliers WHERE user_id=?").get(supplier.id).business_name, "North Shore Seafood");

  const riderResponse = await fetch(`${baseUrl}/api/users`, {
    ...options,
    body: JSON.stringify({
      name: "New Rider",
      email: "new-rider@test.local",
      password: "RiderPass123!",
      role: "delivery"
    })
  });
  assert.equal(riderResponse.status, 201);
  assert.equal((await riderResponse.json()).role, "delivery");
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
  const body = await response.json();
  assert.equal(body.code, "PAYMENT_NOT_CONFIGURED");
  assert.equal(body.error, "Xendit sandbox integration is not configured");
  process.env.XENDIT_SECRET_KEY = previousKey;
});

test("payment request rejects an unsupported online channel", async () => {
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/payments/1/request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ paymentChannel: "UNSUPPORTED" })
  });
  assert.equal(response.status, 400);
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

test("assigned rider can share a live location for customer tracking", async () => {
  const riderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Live Rider", "live-rider@test.local", "hash", "delivery").lastInsertRowid);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(1, 1, "Live Tracking Address").lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,personnel_id,status) VALUES (?,?,'in_transit')")
    .run(orderId, riderId);
  const riderToken = jwt.sign({ id: riderId, role: "delivery" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/deliveries/${orderId}/location`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ latitude: 16.043, longitude: 120.333 })
  });
  assert.equal(response.status, 200);
  const location = await response.json();
  assert.equal(location.current_latitude, 16.043);
  assert.equal(location.current_longitude, 120.333);
  assert.ok(location.location_updated_at);
});

test("customer can confirm receipt only for their own active delivery", async () => {
  const ownOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(1, 1, "Customer delivery").lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?,'assigned')").run(ownOrderId);
  const otherCustomerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Other Customer", "receipt-other-customer@test.local", "hash", "customer").lastInsertRowid);
  const otherOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(otherCustomerId, 1, "Other customer delivery").lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?,'assigned')").run(otherOrderId);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const otherDeliveryUpdate = await fetch(`${baseUrl}/api/deliveries/${otherOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "delivered" })
  });
  assert.equal(otherDeliveryUpdate.status, 403);

  const skippedProgressUpdate = await fetch(`${baseUrl}/api/deliveries/${ownOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_transit" })
  });
  assert.equal(skippedProgressUpdate.status, 403);

  const deliveryUpdate = await fetch(`${baseUrl}/api/deliveries/${ownOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "delivered" })
  });
  assert.equal(deliveryUpdate.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(ownOrderId).status, "delivered");
  assert.equal(db.prepare("SELECT status FROM deliveries WHERE order_id=?").get(ownOrderId).status, "delivered");

  const orderUpdate = await fetch(`${baseUrl}/api/orders/${ownOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "cancelled" })
  });
  assert.equal(orderUpdate.status, 403);
  const orderDelete = await fetch(`${baseUrl}/api/orders/${ownOrderId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal(orderDelete.status, 403);
});

test("admin confirms and assigns only after supplier marks an order ready", async () => {
  const busyRiderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Busy Rider", "busy-rider@test.local", "hash", "delivery").lastInsertRowid);
  const availableRiderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Available Rider", "available-rider@test.local", "hash", "delivery").lastInsertRowid);
  const busyOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(1, 1, "Busy Rider Delivery").lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,personnel_id,status) VALUES (?,?,'assigned')").run(busyOrderId, busyRiderId);
  const newOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(1, 1, "Available Rider Delivery").lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?,'pending')").run(newOrderId);

  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const supplierToken = jwt.sign({ id: 3, role: "supplier" }, process.env.JWT_SECRET);
  const earlyAssignmentResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/assign`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ personnelId: availableRiderId })
  });
  assert.equal(earlyAssignmentResponse.status, 400);
  const supplierConfirmResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "confirmed" })
  });
  assert.equal(supplierConfirmResponse.status, 403);
  const confirmResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "confirmed" })
  });
  assert.equal(confirmResponse.status, 200);
  for (const status of ["preparing", "ready"]) {
    const statusResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });
    assert.equal(statusResponse.status, 200);
  }
  const availableResponse = await fetch(`${baseUrl}/api/deliveries/available-personnel`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(availableResponse.status, 200);
  const riders = await availableResponse.json();
  const provisionedRiderId = db.prepare("SELECT id FROM users WHERE email=?").get("new-rider@test.local").id;
  assert.ok(riders.some((rider) => rider.id === availableRiderId));
  assert.ok(riders.some((rider) => rider.id === provisionedRiderId));
  assert.equal(riders.some((rider) => rider.id === busyRiderId), false);

  const supplierAssignmentResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/assign`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ personnelId: availableRiderId })
  });
  assert.equal(supplierAssignmentResponse.status, 403);
  const assignmentResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/assign`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ personnelId: availableRiderId })
  });
  assert.equal(assignmentResponse.status, 200);
  assert.equal((await assignmentResponse.json()).personnel_id, availableRiderId);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(newOrderId).status, "assigned");

  const deliveriesResponse = await fetch(`${baseUrl}/api/deliveries`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  const deliveries = await deliveriesResponse.json();
  assert.equal(deliveries.find((delivery) => delivery.order_id === newOrderId).personnel_name, "Available Rider");
  const remainingRiders = await (await fetch(`${baseUrl}/api/deliveries/available-personnel`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  })).json();
  assert.deepEqual(remainingRiders.map((rider) => rider.id), [provisionedRiderId]);

  const riderToken = jwt.sign({ id: availableRiderId, role: "delivery" }, process.env.JWT_SECRET);
  const riderOrdersResponse = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  const riderOrders = await riderOrdersResponse.json();
  assert.deepEqual(riderOrders.map((order) => order.id), [newOrderId]);
  assert.equal(riderOrders[0].delivery_status, "assigned");
  const skippedDeliveryResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "delivered" })
  });
  assert.equal(skippedDeliveryResponse.status, 400);
  const inTransitResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_transit" })
  });
  assert.equal(inTransitResponse.status, 200);
  const inTransitOrdersResponse = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  assert.equal((await inTransitOrdersResponse.json())[0].delivery_status, "in_transit");
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(newOrderId).status, "in_transit");
  const riderOrderResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}`, {
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  const riderOrder = await riderOrderResponse.json();
  assert.equal(riderOrder.delivery.personnel_id, availableRiderId);
  assert.equal(riderOrder.delivery.status, "in_transit");
  const deliveredResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "delivered" })
  });
  assert.equal(deliveredResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(newOrderId).status, "delivered");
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

test("XML sitemap lists public application pages", async () => {
  const response = await fetch(`${baseUrl}/sitemap.xml`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/xml/);
  const body = await response.text();
  assert.match(body, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(body, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  assert.match(body, new RegExp(`<loc>${baseUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/</loc>`));
  assert.match(body, /\/architecture<\/loc>/);
  assert.match(body, /\/compare<\/loc>/);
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
  const startingStock = db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity;
  const response = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ productId: 1, quantity: 1 }], deliveryAddress: "Unique API Test Address" })
  });
  assert.equal(response.status, 201);
  const order = await response.json();
  assert.equal(order.status, "pending");
  assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity, startingStock - 1);
});

test("customer can place a cash-on-delivery order", async (t) => {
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
    body: JSON.stringify({
      items: [{ productId: 1, quantity: 1 }],
      deliveryAddress: "Cash on Delivery Test Address",
      paymentMethod: "cash_on_delivery"
    })
  });
  assert.equal(response.status, 201);
  const order = await response.json();
  assert.equal(db.prepare("SELECT provider FROM payments WHERE order_id=?").get(order.id).provider, "cash_on_delivery");
  const detailsResponse = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal((await detailsResponse.json()).payment.method, "cash_on_delivery");
});

test("order confirmation does not deduct stock twice and cancellation restores it", async (t) => {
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
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const supplierToken = jwt.sign({ id: 3, role: "supplier" }, process.env.JWT_SECRET);
  const stockBefore = db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity;
  const createResponse = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ productId: 1, quantity: 2 }],
      deliveryAddress: "Order stock lifecycle test",
      paymentMethod: "cash_on_delivery"
    })
  });
  assert.equal(createResponse.status, 201);
  const order = await createResponse.json();
  assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity, stockBefore - 2);

  const confirmResponse = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "confirmed" })
  });
  assert.equal(confirmResponse.status, 200);
  assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity, stockBefore - 2);

  const conflictingStatusResponse = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_transit" })
  });
  assert.equal(conflictingStatusResponse.status, 400);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(order.id).status, "confirmed");

  for (const status of ["preparing", "ready"]) {
    const statusResponse = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });
    assert.equal(statusResponse.status, 200);
  }

  const riderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Cancellation Test Rider", "cancel-rider@test.local", "hash", "delivery").lastInsertRowid);
  const assignResponse = await fetch(`${baseUrl}/api/deliveries/${order.id}/assign`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ personnelId: riderId })
  });
  assert.equal(assignResponse.status, 200);

  const cancelResponse = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "cancelled" })
  });
  assert.equal(cancelResponse.status, 200);
  assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity, stockBefore);
  const resetDelivery = db.prepare("SELECT status,personnel_id FROM deliveries WHERE order_id=?").get(order.id);
  assert.equal(resetDelivery.status, "pending");
  assert.equal(resetDelivery.personnel_id, null);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(order.id).status, "cancelled");
  const lateDeliveryUpdate = await fetch(`${baseUrl}/api/deliveries/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "delivered" })
  });
  assert.equal(lateDeliveryUpdate.status, 400);
  const deleteResponse = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(deleteResponse.status, 204);
  assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity, stockBefore);
});

test("order creation rejects an unsupported payment method", async () => {
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ productId: 1, quantity: 1 }],
      deliveryAddress: "Invalid Payment Test Address",
      paymentMethod: "barter"
    })
  });
  assert.equal(response.status, 400);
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

test("fish price outlook forecasts from delivered price history and validates the tide scenario", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const headers = { Authorization: `Bearer ${adminToken}` };
  const productId = Number(db.prepare(
    "INSERT INTO products (supplier_id,category_id,name,price) VALUES (1,1,'Outlook Test Fish',150)"
  ).run().lastInsertRowid);
  const insertHistoricalOrder = db.prepare(`
    INSERT INTO orders (customer_id,supplier_id,status,delivery_address,subtotal,total,created_at)
    VALUES (1,1,'delivered','Historical Test Address',?,?,datetime('now',?))
  `);
  const insertHistoricalItem = db.prepare(
    "INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,1,?,?)"
  );
  for (const [price, age] of [[100, 45], [110, 10]]) {
    const orderId = Number(insertHistoricalOrder.run(price, price, `-${age} days`).lastInsertRowid);
    insertHistoricalItem.run(orderId, productId, price, price);
  }

  const response = await fetch(`${baseUrl}/api/reports/fish-price-outlook?highTideUplift=10`, { headers });
  assert.equal(response.status, 200);
  const outlook = await response.json();
  const product = outlook.products.find((item) => item.id === productId);
  assert.equal(outlook.highTideUplift, 10);
  assert.equal(product.previousAvgPrice, 100);
  assert.equal(product.recentAvgPrice, 110);
  assert.equal(product.trendPercent, 10);
  assert.equal(product.forecastPrice, 181.5);
  assert.equal(product.observationCount, 2);

  const invalidResponse = await fetch(`${baseUrl}/api/reports/fish-price-outlook?highTideUplift=51`, { headers });
  assert.equal(invalidResponse.status, 400);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const unauthorizedResponse = await fetch(`${baseUrl}/api/reports/fish-price-outlook`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal(unauthorizedResponse.status, 403);
});

test("harvest report identifies the most harvested fish and difficult season", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const headers = { Authorization: `Bearer ${adminToken}` };
  const insertHarvest = db.prepare(`
    INSERT INTO harvest_records (product_id,harvest_date,quantity,catch_difficulty,market_price)
    VALUES (1,?,?,?,?)
  `);
  insertHarvest.run("2026-01-15", 10, 2, 100);
  insertHarvest.run("2026-07-15", 10, 5, 150);

  const response = await fetch(`${baseUrl}/api/reports/harvest-and-season`, { headers });
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.difficultSeason.name, "Wet season");
  assert.equal(report.difficultSeason.averageDifficulty, 5);
  assert.equal(report.difficultSeason.priceIncreasePercent, 50);
  assert.equal(report.monthly.find((month) => month.month === "2026-07").topFish, "Test Bangus");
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
