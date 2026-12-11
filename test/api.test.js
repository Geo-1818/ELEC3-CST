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

function supplierAssignments(orderId, replacements = {}) {
  return db.prepare("SELECT supplier_id FROM order_supplier_fulfillments WHERE order_id=? ORDER BY supplier_id")
    .all(orderId)
    .map(({ supplier_id }) => ({
      sourceSupplierId: supplier_id,
      supplierId: replacements[supplier_id] || supplier_id
    }));
}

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

test("customer order is visible and notified to its owning supplier after admin confirmation", async () => {
  const supplierId = db.prepare("SELECT id FROM suppliers WHERE user_id=3").get().id;
  const productId = Number(db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
    .run(supplierId, 1, "Supplier Visibility Regression Fish", 100).lastInsertRowid);
  db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,10)").run(productId);
  const testCustomerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Supplier Visibility Customer", "supplier-visibility-customer@test.local", "hash", "customer").lastInsertRowid);
  const customerToken = jwt.sign({ id: testCustomerId, role: "customer" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const supplierToken = jwt.sign({ id: 3, role: "supplier" }, process.env.JWT_SECRET);
  const idempotencyKey = "supplier-visibility-regression";

  const created = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({
      items: [{ productId, quantity: 1 }],
      deliveryAddress: "Supplier visibility test address",
      deliveryFee: 0,
      paymentMethod: "cash_on_delivery"
    })
  });
  assert.equal(created.status, 201);
  const createdOrder = await created.json();
  const persistedOrder = db.prepare("SELECT id,status,supplier_id FROM orders WHERE id=?").get(createdOrder.id);
  const persistedItem = db.prepare(`
    SELECT oi.order_id,oi.product_id,p.supplier_id product_supplier_id
    FROM order_items oi JOIN products p ON p.id=oi.product_id
    WHERE oi.order_id=?
  `).get(createdOrder.id);
  assert.equal(persistedOrder.status, "pending");
  assert.equal(persistedOrder.supplier_id, supplierId);
  assert.equal(persistedItem.order_id, createdOrder.id);
  assert.equal(persistedItem.product_supplier_id, supplierId);

  const supplierOrdersBeforeConfirmationResponse = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  assert.equal(supplierOrdersBeforeConfirmationResponse.status, 200);
  const supplierOrdersBeforeConfirmation = await supplierOrdersBeforeConfirmationResponse.json();
  assert.ok(supplierOrdersBeforeConfirmation.some((order) => order.id === createdOrder.id && order.status === "pending"));

  const supplierNotificationsBeforeConfirmationResponse = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  const supplierNotificationsBeforeConfirmation = await supplierNotificationsBeforeConfirmationResponse.json();
  const receivedNotice = supplierNotificationsBeforeConfirmation.notifications.find((item) => item.title === "New Order Received" && item.entity_id === createdOrder.id);
  assert.ok(receivedNotice);
  assert.match(receivedNotice.message, /Supplier Visibility Regression Fish x 1/);
  assert.equal(receivedNotice.entity_type, "order");

  const duplicateCreate = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({
      items: [{ productId, quantity: 1 }],
      deliveryAddress: "Supplier visibility test address",
      deliveryFee: 0,
      paymentMethod: "cash_on_delivery"
    })
  });
  assert.equal(duplicateCreate.status, 200);
  assert.equal((await duplicateCreate.json()).id, createdOrder.id);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM orders WHERE id=?").get(createdOrder.id).count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND dedupe_key=?")
    .get(3, `order:${createdOrder.id}:supplier-created:${supplierId}`).count, 1);

  const confirmed = await fetch(`${baseUrl}/api/orders/${createdOrder.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "confirmed", supplierAssignments: supplierAssignments(createdOrder.id) })
  });
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).status, "confirmed");
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(createdOrder.id).status, "confirmed");

  const supplierOrdersResponse = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  assert.equal(supplierOrdersResponse.status, 200);
  const supplierOrders = await supplierOrdersResponse.json();
  assert.ok(supplierOrders.some((order) => order.id === createdOrder.id && order.status === "confirmed"));

  const supplierNotificationsResponse = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  assert.equal(supplierNotificationsResponse.status, 200);
  const supplierNotifications = await supplierNotificationsResponse.json();
  const confirmationNotice = supplierNotifications.notifications.find((item) => item.title === "Order Confirmed" && item.entity_id === createdOrder.id);
  assert.ok(confirmationNotice);
  assert.equal(confirmationNotice.entity_type, "order");
  assert.ok(confirmationNotice.message.includes(`order #${createdOrder.id}`));
  assert.equal(confirmationNotice.read, 0);
  assert.equal(supplierNotifications.notifications.filter((item) => item.title === "New Order Received" && item.entity_id === createdOrder.id).length, 1);

  const markedRead = await fetch(`${baseUrl}/api/notifications/${confirmationNotice.id}/read`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  assert.equal(markedRead.status, 204);
  const details = await fetch(`${baseUrl}/api/orders/${createdOrder.id}`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  assert.equal(details.status, 200);
  assert.equal((await details.json()).status, "confirmed");
});

test("admin confirmation assigns a fulfillment to the selected active supplier only", async () => {
  const sourceSupplierId = db.prepare("SELECT id FROM suppliers WHERE user_id=3").get().id;
  const selectedSupplierUserId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Supplier Five", "supplier-five@test.local", "hash", "supplier").lastInsertRowid);
  const selectedSupplierId = Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(selectedSupplierUserId, "Supplier Five Seafood").lastInsertRowid);
  const productId = Number(db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
    .run(sourceSupplierId, 1, "Admin Assignment Fish", 90).lastInsertRowid);
  db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,10)").run(productId);
  const customerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Admin Assignment Customer", "admin-assignment-customer@test.local", "hash", "customer").lastInsertRowid);
  const customerToken = jwt.sign({ id: customerId, role: "customer" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const selectedSupplierToken = jwt.sign({ id: selectedSupplierUserId, role: "supplier" }, process.env.JWT_SECRET);
  const sourceSupplierToken = jwt.sign({ id: 3, role: "supplier" }, process.env.JWT_SECRET);

  const created = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ productId, quantity: 1 }],
      deliveryAddress: "Admin-selected supplier test",
      paymentMethod: "cash_on_delivery"
    })
  });
  assert.equal(created.status, 201);
  const order = await created.json();

  const missingAssignment = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "confirmed" })
  });
  assert.equal(missingAssignment.status, 400);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(order.id).status, "pending");

  const confirmed = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      status: "confirmed",
      supplierAssignments: [{ sourceSupplierId, supplierId: selectedSupplierId }]
    })
  });
  assert.equal(confirmed.status, 200);
  assert.equal(db.prepare("SELECT assigned_supplier_id FROM order_supplier_fulfillments WHERE order_id=? AND supplier_id=?")
    .get(order.id, sourceSupplierId).assigned_supplier_id, selectedSupplierId);
  assert.equal(db.prepare("SELECT supplier_id FROM orders WHERE id=?").get(order.id).supplier_id, selectedSupplierId);

  const supplierOrders = async (token) => {
    const response = await fetch(`${baseUrl}/api/orders`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.ok((await supplierOrders(selectedSupplierToken)).some((item) => item.id === order.id));
  assert.equal((await supplierOrders(sourceSupplierToken)).some((item) => item.id === order.id), false);
  const selectedDetails = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${selectedSupplierToken}` }
  });
  assert.equal(selectedDetails.status, 200);
  assert.deepEqual((await selectedDetails.json()).items.map((item) => item.name), ["Admin Assignment Fish"]);
  const sourceDetails = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${sourceSupplierToken}` }
  });
  assert.equal(sourceDetails.status, 403);

  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND entity_id=? AND title='Order Confirmed'")
    .get(selectedSupplierUserId, order.id).count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=3 AND entity_id=? AND title='Order Confirmed'")
    .get(order.id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=3 AND entity_id=? AND title='New Order Received'")
    .get(order.id).count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND entity_id=? AND title='New Order Received'")
    .get(selectedSupplierUserId, order.id).count, 0);
  const selectedNotifications = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${selectedSupplierToken}` }
  });
  const selectedNotificationList = await selectedNotifications.json();
  const orderConfirmedNotice = selectedNotificationList.notifications.find((item) =>
    item.title === "Order Confirmed" && item.entity_id === order.id
  );
  assert.ok(orderConfirmedNotice);
  assert.ok(orderConfirmedNotice.message.includes("Admin Assignment Fish x 1"));
  assert.ok(selectedNotificationList.unreadCount > 0);

  const preparing = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${selectedSupplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "preparing" })
  });
  assert.equal(preparing.status, 200);
});

test("mixed-supplier checkout keeps one parent order with isolated fulfillment, items, and transitions", async () => {
  const firstSupplierId = db.prepare("SELECT id FROM suppliers WHERE user_id=3").get().id;
  const secondSupplierUserId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Second Fulfillment Supplier", "second-fulfillment-supplier@test.local", "hash", "supplier").lastInsertRowid);
  const secondSupplierId = Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(secondSupplierUserId, "Second Fulfillment Store").lastInsertRowid);
  const unrelatedSupplierUserId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Unrelated Supplier", "unrelated-fulfillment-supplier@test.local", "hash", "supplier").lastInsertRowid);
  db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(unrelatedSupplierUserId, "Unrelated Store");
  const assignedSupplierUserId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Assigned Fulfillment Supplier", "assigned-fulfillment-supplier@test.local", "hash", "supplier").lastInsertRowid);
  const assignedSupplierId = Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(assignedSupplierUserId, "Assigned Fulfillment Store").lastInsertRowid);
  const firstProductId = Number(db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
    .run(firstSupplierId, 1, "First Fulfillment Fish", 80).lastInsertRowid);
  const secondProductId = Number(db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
    .run(secondSupplierId, 1, "Second Fulfillment Fish", 125).lastInsertRowid);
  db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,10)").run(firstProductId);
  db.prepare("INSERT INTO inventory (product_id,quantity) VALUES (?,10)").run(secondProductId);
  const customerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Multi Supplier Customer", "multi-supplier-checkout@test.local", "hash", "customer").lastInsertRowid);
  const customerToken = jwt.sign({ id: customerId, role: "customer" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const firstSupplierToken = jwt.sign({ id: 3, role: "supplier" }, process.env.JWT_SECRET);
  const secondSupplierToken = jwt.sign({ id: secondSupplierUserId, role: "supplier" }, process.env.JWT_SECRET);
  const unrelatedSupplierToken = jwt.sign({ id: unrelatedSupplierUserId, role: "supplier" }, process.env.JWT_SECRET);
  const assignedSupplierToken = jwt.sign({ id: assignedSupplierUserId, role: "supplier" }, process.env.JWT_SECRET);
  const idempotencyKey = "multi-supplier-order-regression";
  const createRequest = () => fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${customerToken}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey
    },
    body: JSON.stringify({
      items: [{ productId: firstProductId, quantity: 2 }, { productId: secondProductId, quantity: 1 }],
      deliveryAddress: "Multi supplier delivery address",
      deliveryFee: 30,
      paymentMethod: "cash_on_delivery"
    })
  });
  const created = await createRequest();
  assert.equal(created.status, 201);
  const order = await created.json();
  assert.equal(order.supplier_id, null);
  assert.equal(order.status, "pending");
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_supplier_fulfillments WHERE order_id=?").get(order.id).count, 2);
  assert.deepEqual(db.prepare("SELECT supplier_id,status FROM order_supplier_fulfillments WHERE order_id=? ORDER BY supplier_id").all(order.id)
    .map((row) => ({ ...row })), [
    { supplier_id: firstSupplierId, status: "pending" },
    { supplier_id: secondSupplierId, status: "pending" }
  ]);
  const retry = await createRequest();
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).id, order.id);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM orders WHERE id=?").get(order.id).count, 1);

  const getSupplierOrders = async (token) => {
    const response = await fetch(`${baseUrl}/api/orders`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const firstOrders = await getSupplierOrders(firstSupplierToken);
  const secondOrders = await getSupplierOrders(secondSupplierToken);
  const unrelatedOrders = await getSupplierOrders(unrelatedSupplierToken);
  assert.ok(firstOrders.some((item) => item.id === order.id && item.supplier_fulfillment_status === "pending"));
  assert.ok(secondOrders.some((item) => item.id === order.id && item.supplier_fulfillment_status === "pending"));
  assert.equal(unrelatedOrders.some((item) => item.id === order.id), false);
  const firstDetailsResponse = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${firstSupplierToken}` }
  });
  const secondDetailsResponse = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${secondSupplierToken}` }
  });
  assert.equal(firstDetailsResponse.status, 200);
  assert.equal(secondDetailsResponse.status, 200);
  const firstDetails = await firstDetailsResponse.json();
  const secondDetails = await secondDetailsResponse.json();
  assert.deepEqual(firstDetails.items.map((item) => item.name), ["First Fulfillment Fish"]);
  assert.deepEqual(secondDetails.items.map((item) => item.name), ["Second Fulfillment Fish"]);
  assert.equal(firstDetails.supplierFulfillments.length, 1);
  assert.equal(secondDetails.supplierFulfillments.length, 1);
  const forbiddenDetails = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${unrelatedSupplierToken}` }
  });
  assert.equal(forbiddenDetails.status, 403);
  const forbiddenStatus = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${unrelatedSupplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "preparing" })
  });
  assert.equal(forbiddenStatus.status, 403);

  for (const [userId, supplierId, productName] of [
    [3, firstSupplierId, "First Fulfillment Fish"],
    [secondSupplierUserId, secondSupplierId, "Second Fulfillment Fish"]
  ]) {
    const received = db.prepare("SELECT title,message,entity_type,entity_id FROM notifications WHERE user_id=? AND dedupe_key=?")
      .get(userId, `order:${order.id}:supplier-created:${supplierId}`);
    assert.equal(received.title, "New Order Received");
    assert.match(received.message, new RegExp(productName));
    assert.equal(received.entity_type, "order");
    assert.equal(received.entity_id, order.id);
    assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND dedupe_key=?")
      .get(userId, `order:${order.id}:supplier-created:${supplierId}`).count, 1);
  }
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND entity_id=? AND title='New Order Received'")
    .get(unrelatedSupplierUserId, order.id).count, 0);

  const confirm = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      status: "confirmed",
      supplierAssignments: supplierAssignments(order.id, { [firstSupplierId]: assignedSupplierId })
    })
  });
  assert.equal(confirm.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(order.id).status, "confirmed");
  assert.equal(db.prepare("SELECT assigned_supplier_id FROM order_supplier_fulfillments WHERE order_id=? AND supplier_id=?")
    .get(order.id, firstSupplierId).assigned_supplier_id, assignedSupplierId);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_supplier_fulfillments WHERE order_id=? AND status='confirmed'").get(order.id).count, 2);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE entity_id=? AND title='Order Confirmed'").get(order.id).count, 2);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND entity_id=? AND title='Order Confirmed'")
    .get(3, order.id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND entity_id=? AND title='Order Confirmed'")
    .get(assignedSupplierUserId, order.id).count, 1);
  assert.ok((await getSupplierOrders(assignedSupplierToken)).some((item) => item.id === order.id));
  assert.equal((await getSupplierOrders(firstSupplierToken)).some((item) => item.id === order.id), false);
  const assignedDetailsResponse = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${assignedSupplierToken}` }
  });
  assert.equal(assignedDetailsResponse.status, 200);
  assert.deepEqual((await assignedDetailsResponse.json()).items.map((item) => item.name), ["First Fulfillment Fish"]);
  const reassignedSourceDetails = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${firstSupplierToken}` }
  });
  assert.equal(reassignedSourceDetails.status, 403);

  const updateSupplierStatus = (token, status) => fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status })
  });
  const firstPreparing = await updateSupplierStatus(assignedSupplierToken, "preparing");
  assert.equal(firstPreparing.status, 200);
  assert.equal((await firstPreparing.json()).status, "preparing");
  const secondDetailsDuringPreparation = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${secondSupplierToken}` }
  });
  const secondOrderDuringPreparation = await secondDetailsDuringPreparation.json();
  assert.equal(secondOrderDuringPreparation.status, "preparing");
  assert.equal(secondOrderDuringPreparation.supplier_fulfillment_status, "confirmed");
  assert.deepEqual(secondOrderDuringPreparation.items.map((item) => item.name), ["Second Fulfillment Fish"]);

  const prematureAssignment = await fetch(`${baseUrl}/api/deliveries/${order.id}/assign`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ personnelId: 1 })
  });
  assert.equal(prematureAssignment.status, 400);

  assert.equal((await updateSupplierStatus(assignedSupplierToken, "ready")).status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(order.id).status, "preparing");
  assert.equal((await updateSupplierStatus(secondSupplierToken, "preparing")).status, 200);
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=2 AND entity_id=? AND title='Supplier fulfillment updated'")
    .get(order.id));
  assert.equal((await updateSupplierStatus(secondSupplierToken, "ready")).status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(order.id).status, "ready");
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_supplier_fulfillments WHERE order_id=? AND status='ready'").get(order.id).count, 2);
  const adminDetailsResponse = await fetch(`${baseUrl}/api/orders/${order.id}`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const adminDetails = await adminDetailsResponse.json();
  assert.equal(adminDetails.items.length, 2);
  assert.equal(adminDetails.supplierFulfillments.length, 2);
  assert.equal(adminDetails.supplierFulfillmentHistory.length, 8);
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

test("payment webhook handles expired events before payment proof verification", async () => {
  const createTestPayment = (reference) => {
    const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address,total) VALUES (?,?,?,?)")
      .run(1, 1, `Webhook ${reference}`, 350).lastInsertRowid);
    db.prepare("INSERT INTO payments (order_id,provider_reference,amount,status) VALUES (?,?,350,'pending')")
      .run(orderId, reference);
    return orderId;
  };
  const expiredOrderId = createTestPayment("TEST-EXPIRED-1");
  const expiredResponse = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-callback-token": "test-webhook-token" },
    body: JSON.stringify({ external_id: "TEST-EXPIRED-1", status: "EXPIRED", amount: 350 })
  });
  assert.equal(expiredResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(expiredOrderId).status, "expired");
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const proofResponse = await fetch(`${baseUrl}/api/payments/${expiredOrderId}/proof`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: "Receipt after expired checkout" })
  });
  assert.equal(proofResponse.status, 201);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(expiredOrderId).status, "pending");
  const verificationResponse = await fetch(`${baseUrl}/api/payments/${expiredOrderId}/verify`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved" })
  });
  assert.equal(verificationResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(expiredOrderId).status, "paid");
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

test("admin payment monitoring includes payment method, status, reference, and date", async () => {
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const response = await fetch(`${baseUrl}/api/payments`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(response.status, 200);
  const records = await response.json();
  const record = records.find((payment) => payment.order_id === 1);
  assert.equal(record.payment_method, "xendit");
  assert.ok(record.payment_status);
  assert.equal(record.provider_reference, "TEST-WEBHOOK-1");
  assert.ok(record.payment_date);
});

test("only the assigned rider can record pending cash-on-delivery payment after handoff", async () => {
  const codCustomerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("COD Customer", "cod-customer@test.local", "hash", "customer").lastInsertRowid);
  const riderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role,active) VALUES (?,?,?,?,0)")
    .run("COD Rider", "cod-rider@test.local", "hash", "delivery").lastInsertRowid);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address,total) VALUES (?,?,?, ?,?)")
    .run(codCustomerId, 1, "awaiting_receipt_confirmation", "COD collection address", 100).lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,personnel_id,status) VALUES (?,?,'in_transit')").run(orderId, riderId);
  db.prepare("INSERT INTO payments (order_id,provider,amount,status) VALUES (?,'cash_on_delivery',100,'pending')").run(orderId);
  const wrongRiderToken = jwt.sign({ id: -1, role: "delivery" }, process.env.JWT_SECRET);
  const customerToken = jwt.sign({ id: codCustomerId, role: "customer" }, process.env.JWT_SECRET);
  const assignedRiderToken = jwt.sign({ id: riderId, role: "delivery" }, process.env.JWT_SECRET);
  const cashProof = await fetch(`${baseUrl}/api/payments/${orderId}/proof`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: "Should not verify COD" })
  });
  assert.equal(cashProof.status, 400);

  const unauthorized = await fetch(`${baseUrl}/api/payments/${orderId}/cash-collection`, {
    method: "POST",
    headers: { Authorization: `Bearer ${wrongRiderToken}`, "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(unauthorized.status, 403);
  const customerAttempt = await fetch(`${baseUrl}/api/payments/${orderId}/cash-collection`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(customerAttempt.status, 403);

  const collected = await fetch(`${baseUrl}/api/payments/${orderId}/cash-collection`, {
    method: "POST",
    headers: { Authorization: `Bearer ${assignedRiderToken}`, "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(collected.status, 200);
  const result = await collected.json();
  assert.equal(result.status, "paid");
  assert.equal(db.prepare("SELECT verified_by FROM payments WHERE order_id=?").get(orderId).verified_by, riderId);
  assert.equal(db.prepare("SELECT source FROM payment_status_history WHERE payment_id=(SELECT id FROM payments WHERE order_id=?) ORDER BY id DESC LIMIT 1").get(orderId).source, "cash_on_delivery_collection");
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(orderId).status, "awaiting_receipt_confirmation");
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

test("customers can request cancellation and admins can approve or reject without changing payment status", async () => {
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const createTestOrder = (address) => {
    const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
      .run(1, 1, address).lastInsertRowid);
    db.prepare("INSERT INTO payments (order_id,amount,status) VALUES (?,100,'pending')").run(orderId);
    return orderId;
  };
  const otherCustomerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Cancellation Other Customer", "cancellation-other@test.local", "hash", "customer").lastInsertRowid);
  const otherOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(otherCustomerId, 1, "Other customer's order").lastInsertRowid);
  const unauthorizedRequest = await fetch(`${baseUrl}/api/orders/${otherOrderId}/cancellation-request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Not my order" })
  });
  assert.equal(unauthorizedRequest.status, 403);

  const approvedOrderId = createTestOrder("Cancellation approval test");
  const requestResponse = await fetch(`${baseUrl}/api/orders/${approvedOrderId}/cancellation-request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Ordered by mistake" })
  });
  assert.equal(requestResponse.status, 201);
  assert.equal((await requestResponse.json()).status, "pending");

  const duplicateRequest = await fetch(`${baseUrl}/api/orders/${approvedOrderId}/cancellation-request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Duplicate request" })
  });
  assert.equal(duplicateRequest.status, 400);

  const requestsResponse = await fetch(`${baseUrl}/api/orders/cancellation-requests`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.ok((await requestsResponse.json()).some((request) => request.order_id === approvedOrderId));
  const approveResponse = await fetch(`${baseUrl}/api/orders/${approvedOrderId}/cancellation-request`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved", remarks: "Approved by admin" })
  });
  assert.equal(approveResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(approvedOrderId).status, "cancelled");
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(approvedOrderId).status, "pending");
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=1 AND title='Cancellation approved'").get());

  const rejectedOrderId = createTestOrder("Cancellation rejection test");
  const rejectedRequest = await fetch(`${baseUrl}/api/orders/${rejectedOrderId}/cancellation-request`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ reason: "Changed my mind" })
  });
  assert.equal(rejectedRequest.status, 201);
  const rejectResponse = await fetch(`${baseUrl}/api/orders/${rejectedOrderId}/cancellation-request`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "rejected" })
  });
  assert.equal(rejectResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(rejectedOrderId).status, "pending");
  assert.equal(db.prepare("SELECT status FROM order_cancellation_requests WHERE order_id=?").get(rejectedOrderId).status, "rejected");
});

test("payment proof verification and refund remain independent from order status", async () => {
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const supplierToken = jwt.sign({ id: 3, role: "supplier" }, process.env.JWT_SECRET);
  const createTestOrder = (address) => {
    const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
      .run(1, 1, address).lastInsertRowid);
    db.prepare("INSERT INTO payments (order_id,amount,status) VALUES (?,100,'pending')").run(orderId);
    return orderId;
  };
  const approvedOrderId = createTestOrder("Payment verification approval test");
  const proofResponse = await fetch(`${baseUrl}/api/payments/${approvedOrderId}/proof`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: "Receipt reference TX-12345" })
  });
  assert.equal(proofResponse.status, 201);
  const detailsResponse = await fetch(`${baseUrl}/api/orders/${approvedOrderId}`, {
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.ok((await detailsResponse.json()).paymentVerifications.some((request) => request.proof === "Receipt reference TX-12345"));
  const supplierProofResponse = await fetch(`${baseUrl}/api/payments/${approvedOrderId}/proof`, {
    method: "POST",
    headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: "unauthorized" })
  });
  assert.equal(supplierProofResponse.status, 403);
  const adminProofList = await fetch(`${baseUrl}/api/payments/verifications/pending`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.ok((await adminProofList.json()).some((request) => request.order_id === approvedOrderId));

  const approveResponse = await fetch(`${baseUrl}/api/payments/${approvedOrderId}/verify`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved" })
  });
  assert.equal(approveResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(approvedOrderId).status, "paid");
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(approvedOrderId).status, "pending");

  const refundResponse = await fetch(`${baseUrl}/api/payments/${approvedOrderId}/refund`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ refundReference: "REFUND-TX-12345" })
  });
  assert.equal(refundResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(approvedOrderId).status, "refunded");

  const rejectedOrderId = createTestOrder("Payment verification rejection test");
  const rejectedProof = await fetch(`${baseUrl}/api/payments/${rejectedOrderId}/proof`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: "Unrecognized transfer" })
  });
  assert.equal(rejectedProof.status, 201);
  const rejectResponse = await fetch(`${baseUrl}/api/payments/${rejectedOrderId}/verify`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "rejected", remarks: "No matching transfer" })
  });
  assert.equal(rejectResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(rejectedOrderId).status, "failed");
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(rejectedOrderId).status, "pending");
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

test("customer can confirm receipt only for their own awaiting order", async () => {
  const ownOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(1, 1, "Customer delivery").lastInsertRowid);
  db.prepare("UPDATE orders SET status='awaiting_receipt_confirmation' WHERE id=?").run(ownOrderId);
  db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?,'in_transit')").run(ownOrderId);
  const otherCustomerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Other Customer", "receipt-other-customer@test.local", "hash", "customer").lastInsertRowid);
  const otherOrderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(otherCustomerId, 1, "Other customer delivery").lastInsertRowid);
  db.prepare("UPDATE orders SET status='awaiting_receipt_confirmation' WHERE id=?").run(otherOrderId);
  db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?,'in_transit')").run(otherOrderId);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const otherDeliveryUpdate = await fetch(`${baseUrl}/api/orders/${otherOrderId}/receipt-confirmation`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ received: true })
  });
  assert.equal(otherDeliveryUpdate.status, 403);

  const skippedProgressUpdate = await fetch(`${baseUrl}/api/deliveries/${ownOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_transit" })
  });
  assert.equal(skippedProgressUpdate.status, 403);

  const deliveryUpdate = await fetch(`${baseUrl}/api/orders/${ownOrderId}/receipt-confirmation`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ received: true })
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
  db.prepare("INSERT INTO payments (order_id,provider,amount,status) VALUES (?,'cash_on_delivery',100,'pending')").run(newOrderId);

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
    body: JSON.stringify({ status: "confirmed", supplierAssignments: [{ sourceSupplierId: 1, supplierId: 1 }] })
  });
  assert.equal(supplierConfirmResponse.status, 403);
  const confirmResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "confirmed", supplierAssignments: [{ sourceSupplierId: 1, supplierId: 1 }] })
  });
  assert.equal(confirmResponse.status, 200);
  const supplierOrderResponse = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${supplierToken}` }
  });
  const supplierOrders = await supplierOrderResponse.json();
  const supplierOrder = supplierOrders.find((order) => order.id === newOrderId);
  assert.equal(supplierOrder.status, "confirmed");
  assert.equal(supplierOrder.payment_provider, "cash_on_delivery");
  assert.equal(supplierOrder.payment_status, "pending");
  const supplierNotice = db.prepare("SELECT title,message,entity_type,entity_id FROM notifications WHERE user_id=? AND entity_id=? AND title='Order Confirmed'")
    .get(3, newOrderId);
  assert.equal(supplierNotice.title, "Order Confirmed");
  assert.match(supplierNotice.message, /Cash on delivery/);
  assert.equal(supplierNotice.entity_type, "order");
  assert.equal(supplierNotice.entity_id, newOrderId);
  for (const status of ["preparing", "ready"]) {
    const statusResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}/status`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });
    assert.equal(statusResponse.status, 200);
  }
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=? AND entity_id=? AND message=?")
    .get(2, newOrderId, `Order #${newOrderId} is now preparing.`));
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
  const requestConfirmationResponse = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "awaiting_receipt_confirmation" })
  });
  assert.equal(requestConfirmationResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(newOrderId).status, "awaiting_receipt_confirmation");
  const duplicateRequest = await fetch(`${baseUrl}/api/deliveries/${newOrderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "awaiting_receipt_confirmation" })
  });
  assert.equal(duplicateRequest.status, 400);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const deliveredResponse = await fetch(`${baseUrl}/api/orders/${newOrderId}/receipt-confirmation`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ received: true })
  });
  assert.equal(deliveredResponse.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(newOrderId).status, "delivered");
  const duplicateReceipt = await fetch(`${baseUrl}/api/orders/${newOrderId}/receipt-confirmation`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ received: true })
  });
  assert.equal(duplicateReceipt.status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM order_status_history WHERE order_id=?").get(newOrderId).count, 7);
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=? AND message LIKE ?").get(availableRiderId, `%Order #${newOrderId}%`));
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

test("admin verifies submitted delivery proof when customer cannot confirm receipt", async () => {
  const riderId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Proof Test Rider", "proof-rider@test.local", "hash", "delivery").lastInsertRowid);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address) VALUES (?,?,?,?)")
    .run(1, 1, "assigned", "Proof verification address").lastInsertRowid);
  db.prepare("INSERT INTO deliveries (order_id,personnel_id,status) VALUES (?,?,'assigned')").run(orderId, riderId);
  const riderToken = jwt.sign({ id: riderId, role: "delivery" }, process.env.JWT_SECRET);
  const adminToken = jwt.sign({ id: 2, role: "admin" }, process.env.JWT_SECRET);
  const customerToken = jwt.sign({ id: 1, role: "customer" }, process.env.JWT_SECRET);
  const pickup = await fetch(`${baseUrl}/api/deliveries/${orderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_transit" })
  });
  assert.equal(pickup.status, 200);
  const requestConfirmation = await fetch(`${baseUrl}/api/deliveries/${orderId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "awaiting_receipt_confirmation" })
  });
  assert.equal(requestConfirmation.status, 200);

  const notReceived = await fetch(`${baseUrl}/api/orders/${orderId}/receipt-confirmation`, {
    method: "POST",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ received: false })
  });
  assert.equal(notReceived.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(orderId).status, "awaiting_receipt_confirmation");
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=2 AND title='Delivery needs investigation'").get());
  const riderOrderDetails = await fetch(`${baseUrl}/api/orders/${orderId}`, {
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  assert.equal((await riderOrderDetails.json()).confirmationReports.length, 1);

  const verifyWithoutProof = await fetch(`${baseUrl}/api/deliveries/${orderId}/verify`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  assert.equal(verifyWithoutProof.status, 400);
  const proofUpload = await fetch(`${baseUrl}/api/deliveries/${orderId}/proof`, {
    method: "POST",
    headers: { Authorization: `Bearer ${riderToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: "Handed order to recipient at the front entrance", remarks: "Customer was unavailable for app confirmation" })
  });
  assert.equal(proofUpload.status, 201);
  const verified = await fetch(`${baseUrl}/api/deliveries/${orderId}/verify`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  assert.equal(verified.status, 200);
  assert.equal(db.prepare("SELECT status FROM orders WHERE id=?").get(orderId).status, "delivered");
  const proof = db.prepare("SELECT verified_by,verified_at FROM order_delivery_proofs WHERE order_id=?").get(orderId);
  assert.equal(proof.verified_by, 2);
  assert.ok(proof.verified_at);
  const history = db.prepare("SELECT new_status,updated_by_id,updated_by_role FROM order_status_history WHERE order_id=? ORDER BY id DESC LIMIT 1").get(orderId);
  assert.deepEqual({ ...history }, { new_status: "delivered", updated_by_id: 2, updated_by_role: "admin" });
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=1 AND message LIKE ?").get(`%Order #${orderId}%`));
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=3 AND message LIKE ?").get(`%Order #${orderId}%`));
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id=? AND message LIKE ?").get(riderId, `%Order #${orderId}%`));
  const riderNotifications = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  const riderNotificationData = await riderNotifications.json();
  const statusNotice = riderNotificationData.notifications.find((item) => item.message.includes(`Order #${orderId}`));
  assert.ok(statusNotice);
  const wrongOwnerRead = await fetch(`${baseUrl}/api/notifications/${statusNotice.id}/read`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}` }
  });
  assert.equal(wrongOwnerRead.status, 404);
  const markRead = await fetch(`${baseUrl}/api/notifications/${statusNotice.id}/read`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${riderToken}` }
  });
  assert.equal(markRead.status, 204);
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
    body: JSON.stringify({ status: "confirmed", supplierAssignments: supplierAssignments(order.id) })
  });
  assert.equal(confirmResponse.status, 200);
  assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id=1").get().quantity, stockBefore - 2);

  const conflictingStatusResponse = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${supplierToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "in_transit" })
  });
  assert.equal(conflictingStatusResponse.status, 403);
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
  assert.equal(db.prepare("SELECT status FROM payments WHERE order_id=?").get(order.id).status, "pending");
  const lateDeliveryUpdate = await fetch(`${baseUrl}/api/deliveries/${order.id}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "delivered" })
  });
  assert.equal(lateDeliveryUpdate.status, 403);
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
