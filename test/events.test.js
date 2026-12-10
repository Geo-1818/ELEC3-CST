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
