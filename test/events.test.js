import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, initializeSchema } from "../src/db/database.js";
import { orderEvents } from "../src/events/orderEvents.js";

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

test("order and delivery events notify the relevant roles", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  initializeSchema(db);
  const addUser = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)");
  const adminId = Number(addUser.run("Event Admin", "event-admin@test.local", "hash", "admin").lastInsertRowid);
  const supplierUserId = Number(addUser.run("Event Supplier", "event-supplier@test.local", "hash", "supplier").lastInsertRowid);
  const riderId = Number(addUser.run("Event Rider", "event-rider@test.local", "hash", "delivery").lastInsertRowid);
  const supplierId = Number(db.prepare("INSERT INTO suppliers (user_id,business_name) VALUES (?,?)")
    .run(supplierUserId, "Event Supplier").lastInsertRowid);
  const customerId = Number(addUser.run("Event Customer", "event-customer2@test.local", "hash", "customer").lastInsertRowid);
  const orderId = Number(db.prepare("INSERT INTO orders (customer_id,supplier_id,delivery_address) VALUES (?,?,?)")
    .run(customerId, supplierId, "Event Test Address").lastInsertRowid);

  orderEvents.emit("order:created", { db, orderId, customerId, supplierId });
  orderEvents.emit("order:statusChanged", {
    db, orderId, customerId, supplierId, status: "ready", actorRole: "supplier"
  });
  orderEvents.emit("delivery:assigned", { db, orderId, personnelId: riderId });

  const notifications = db.prepare("SELECT user_id,title FROM notifications ORDER BY id").all();
  assert.deepEqual(notifications.map(({ user_id, title }) => [user_id, title]), [
    [customerId, "Order placed"],
    [adminId, "New order needs review"],
    [supplierUserId, "New customer order"],
    [customerId, "Order status updated"],
    [adminId, "Order ready for dispatch"],
    [riderId, "Delivery assigned"]
  ]);

  orderEvents.emit("payment:statusChanged", { db, orderId, customerId, status: "failed" });
  orderEvents.emit("delivery:statusChanged", {
    db, orderId, customerId, personnelId: riderId, status: "failed", actorRole: "delivery"
  });
  orderEvents.emit("delivery:statusChanged", {
    db, orderId, customerId, personnelId: riderId, status: "delivered", actorRole: "customer"
  });
  const roleNotifications = db.prepare("SELECT user_id,title FROM notifications ORDER BY id").all();
  assert.ok(roleNotifications.some(({ user_id, title }) => user_id === customerId && title === "Payment status updated"));
  assert.ok(roleNotifications.some(({ user_id, title }) => user_id === adminId && title === "Payment needs attention"));
  assert.ok(roleNotifications.some(({ user_id, title }) => user_id === adminId && title === "Delivery needs attention"));
  assert.ok(roleNotifications.some(({ user_id, title }) => user_id === riderId && title === "Customer confirmed receipt"));
});
