import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, initializeSchema } from "../src/db/database.js";
import { orderEvents, recordPaymentHistory } from "../src/events/orderEvents.js";

test("order status change listener inserts a customer notification", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  initializeSchema(db);
  const customerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Event Customer", "event@test.local", "hash", "customer").lastInsertRowid);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,delivery_address) VALUES (?,?)")
    .run(customerId, "Event Test Address").lastInsertRowid);

  orderEvents.emit("order:statusChanged", { db, orderId, customerId, status: "confirmed" });

  const notification = db.prepare("SELECT user_id,title,message FROM notifications").get();
  assert.deepEqual({ ...notification }, {
    user_id: customerId,
    title: "Order status updated",
    message: `Order #${orderId} is now confirmed.`
  });
});

test("order creation notifies each supplier with only that supplier's ordered items", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  initializeSchema(db);
  const customerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Multi Supplier Customer", "multi-supplier-customer@test.local", "hash", "customer").lastInsertRowid);
  const supplierUserIds = ["first", "second", "unrelated"].map((name) => Number(
    db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
      .run(`${name} supplier`, `${name}-supplier@test.local`, "hash", "supplier").lastInsertRowid
  ));
  const supplierIds = supplierUserIds.map((userId, index) => Number(
    db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
      .run(userId, `Supplier ${index + 1}`).lastInsertRowid
  ));
  const categoryId = Number(db.prepare("INSERT INTO categories (name) VALUES (?)").run("Event Fish").lastInsertRowid);
  const productIds = [
    db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
      .run(supplierIds[0], categoryId, "First Supplier Salmon", 100).lastInsertRowid,
    db.prepare("INSERT INTO products (supplier_id,category_id,name,price) VALUES (?,?,?,?)")
      .run(supplierIds[1], categoryId, "Second Supplier Tuna", 150).lastInsertRowid
  ].map(Number);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(customerId, supplierIds[0], "Multi supplier address").lastInsertRowid);
  const addItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
  addItem.run(orderId, productIds[0], 2, 100, 200);
  addItem.run(orderId, productIds[1], 3, 150, 450);

  const event = { db, orderId, customerId };
  orderEvents.emit("order:created", event);
  orderEvents.emit("order:created", event);

  const firstNotice = db.prepare("SELECT title,message,entity_type,entity_id FROM notifications WHERE user_id=? AND dedupe_key=?")
    .get(supplierUserIds[0], `order:${orderId}:supplier-created:${supplierIds[0]}`);
  const secondNotice = db.prepare("SELECT title,message,entity_type,entity_id FROM notifications WHERE user_id=? AND dedupe_key=?")
    .get(supplierUserIds[1], `order:${orderId}:supplier-created:${supplierIds[1]}`);
  assert.equal(firstNotice.title, "New Order Received");
  assert.match(firstNotice.message, /First Supplier Salmon x 2/);
  assert.doesNotMatch(firstNotice.message, /Second Supplier Tuna/);
  assert.equal(secondNotice.title, "New Order Received");
  assert.match(secondNotice.message, /Second Supplier Tuna x 3/);
  assert.doesNotMatch(secondNotice.message, /First Supplier Salmon/);
  assert.equal(firstNotice.entity_type, "order");
  assert.equal(firstNotice.entity_id, orderId);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE user_id=? AND entity_id=? AND title='New Order Received'")
    .get(supplierUserIds[2], orderId).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications WHERE title='New Order Received' AND entity_id=?")
    .get(orderId).count, 2);
});

test("payment status notifications deduplicate one history event but preserve later transitions", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  initializeSchema(db);
  const customerId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Payment Event Customer", "payment-event-customer@test.local", "hash", "customer").lastInsertRowid);
  const adminId = Number(db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)")
    .run("Payment Event Admin", "payment-event-admin@test.local", "hash", "admin").lastInsertRowid);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,delivery_address) VALUES (?,?)")
    .run(customerId, "Payment Event Address").lastInsertRowid);
  const paymentId = Number(db.prepare("INSERT INTO payments (order_id,amount) VALUES (?,100)")
    .run(orderId).lastInsertRowid);
  const historyId = recordPaymentHistory(db, {
    paymentId, previousStatus: "pending", newStatus: "failed", user: { id: adminId, role: "admin" }, source: "admin_verification"
  });
  const event = { db, paymentId, orderId, customerId, status: "failed", historyId };

  orderEvents.emit("payment:statusChanged", event);
  orderEvents.emit("payment:statusChanged", event);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications").get().count, 2);

  const retryHistoryId = recordPaymentHistory(db, {
    paymentId, previousStatus: "failed", newStatus: "failed", user: { id: adminId, role: "admin" }, source: "admin_verification"
  });
  orderEvents.emit("payment:statusChanged", { ...event, historyId: retryHistoryId });
  assert.equal(db.prepare("SELECT COUNT(*) count FROM notifications").get().count, 4);
});
