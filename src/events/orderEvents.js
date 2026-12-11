import { EventEmitter } from "node:events";

export const orderEvents = new EventEmitter();

function notifyUser(db, userId, title, message) {
  if (userId == null || !Number.isInteger(Number(userId))) return;
  db.prepare("INSERT INTO notifications (user_id,title,message) VALUES (?,?,?)")
    .run(Number(userId), title, message);
}

function notifyRole(db, role, title, message) {
  const recipients = db.prepare("SELECT id FROM users WHERE role=? AND active=1").all(role);
  for (const recipient of recipients) notifyUser(db, recipient.id, title, message);
}

function notifySupplier(db, supplierId, title, message) {
  const supplier = db.prepare(`
    SELECT s.user_id FROM suppliers s
    JOIN users u ON u.id=s.user_id
    WHERE s.id=? AND s.active=1 AND u.active=1
  `).get(supplierId);
  if (supplier) notifyUser(db, supplier.user_id, title, message);
}

orderEvents.on("order:created", ({ db, orderId, customerId, supplierId }) => {
  notifyUser(db, customerId, "Order placed", `Order #${orderId} was placed and is waiting for admin confirmation.`);
  notifyRole(db, "admin", "New order needs review", `Order #${orderId} is waiting for confirmation.`);
  notifySupplier(db, supplierId, "New customer order", `Order #${orderId} was placed. It will be ready for preparation after admin confirmation.`);
});

orderEvents.on("order:statusChanged", ({ db, orderId, customerId, supplierId, status, actorRole }) => {
  notifyUser(db, customerId, "Order status updated", `Order #${orderId} is now ${status}.`);
  if (status === "ready") {
    notifyRole(db, "admin", "Order ready for dispatch", `Order #${orderId} is ready for rider assignment.`);
  }
  if (actorRole === "admin" && ["confirmed", "rejected", "cancelled"].includes(status)) {
    notifySupplier(db, supplierId, "Order decision updated", `Order #${orderId} was ${status} by the admin.`);
  }
});

orderEvents.on("delivery:assigned", ({ db, orderId, personnelId }) => {
  notifyUser(db, personnelId, "Delivery assigned", `Order #${orderId} is ready for pickup.`);
});

orderEvents.on("delivery:cancelled", ({ db, orderId, personnelId }) => {
  notifyUser(db, personnelId, "Delivery assignment cancelled", `Your assignment for order #${orderId} was cancelled.`);
});

orderEvents.on("delivery:statusChanged", ({ db, orderId, customerId, personnelId, status, actorRole }) => {
  if (status !== "delivered") {
    notifyUser(db, customerId, "Delivery update", `Order #${orderId} delivery is now ${status}.`);
  }
  if (status === "failed") {
    notifyRole(db, "admin", "Delivery needs attention", `Delivery for order #${orderId} was marked failed.`);
  }
  if (status === "delivered" && actorRole === "customer") {
    notifyUser(db, personnelId, "Customer confirmed receipt", `The customer confirmed receipt of order #${orderId}.`);
  }
});

orderEvents.on("payment:statusChanged", ({ db, orderId, customerId, status }) => {
  notifyUser(db, customerId, "Payment status updated", `Payment for order #${orderId} is ${status}.`);
  if (["failed", "expired"].includes(status)) {
    notifyRole(db, "admin", "Payment needs attention", `Payment for order #${orderId} is ${status}.`);
  }
});
