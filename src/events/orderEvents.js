import { EventEmitter } from "node:events";

export const orderEvents = new EventEmitter();

// Persist a customer notification whenever a committed order status changes.
orderEvents.on("order:statusChanged", ({ db, orderId, customerId, status }) => {
  db.prepare("INSERT INTO notifications (user_id,title,message) VALUES (?,?,?)")
    .run(customerId, "Order status updated", `Order #${orderId} is now ${status}.`);
});
