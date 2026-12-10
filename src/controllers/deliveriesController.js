import { runTransaction } from "../db/database.js";
import { orderEvents } from "../events/orderEvents.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";

export function createDeliveriesController(db) {
  return {
    list(req, res, next) {
      let rows;
      if (req.user.role === "admin") rows = db.prepare("SELECT d.*,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id ORDER BY d.id").all();
      else if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier) return next(forbidden());
        rows = db.prepare("SELECT d.*,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE o.supplier_id=? ORDER BY d.id").all(supplier.id);
      } else if (req.user.role === "customer") rows = db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE o.customer_id=? ORDER BY d.id").all(req.user.id);
      else if (req.user.role === "delivery") rows = db.prepare("SELECT d.*,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.personnel_id=? ORDER BY d.id").all(req.user.id);
      else return next(forbidden());
      res.json(rows);
    },
    assign(req, res, next) {
      const orderId = Number(req.params.orderId);
      const personnelId = Number(req.body.personnelId);
      if (!Number.isInteger(personnelId)) return next(badRequest("personnelId is required"));
      if (!db.prepare("SELECT id FROM users WHERE id=? AND role='delivery' AND active=1").get(personnelId)) return next(badRequest("Valid delivery personnel required"));
      if (!db.prepare("SELECT id FROM deliveries WHERE order_id=?").get(orderId)) return next(notFound("Delivery"));
      const order = db.prepare("SELECT customer_id FROM orders WHERE id=?").get(orderId);
      db.prepare("UPDATE deliveries SET personnel_id=?,status='assigned',assigned_at=CURRENT_TIMESTAMP WHERE order_id=?").run(personnelId, orderId);
      db.prepare("UPDATE orders SET status='assigned',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);
      orderEvents.emit("order:statusChanged", { db, orderId, customerId: order.customer_id, status: "assigned" });
      res.json(db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId));
    },
    updateStatus(req, res, next) {
      const orderId = Number(req.params.orderId);
      const delivery = db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId);
      if (!delivery) return next(notFound("Delivery"));
      if (req.user.role === "delivery" && delivery.personnel_id !== req.user.id) return next(forbidden());
      if (!["picked_up", "in_transit", "delivered", "failed"].includes(req.body.status)) return next(badRequest("Invalid delivery status"));
      const order = db.prepare("SELECT customer_id,status FROM orders WHERE id=?").get(orderId);
      runTransaction(db, () => {
        db.prepare("UPDATE deliveries SET status=?,delivered_at=? WHERE order_id=?")
          .run(req.body.status, req.body.status === "delivered" ? new Date().toISOString() : null, orderId);
        if (req.body.status === "delivered") db.prepare("UPDATE orders SET status='delivered',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderId);
      });
      if (req.body.status === "delivered" && order.status !== "delivered") {
        orderEvents.emit("order:statusChanged", { db, orderId, customerId: order.customer_id, status: "delivered" });
      }
      res.json(db.prepare("SELECT d.*,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.order_id=?").get(orderId));
    }
  };
}
