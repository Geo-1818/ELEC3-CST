import { runTransaction } from "../db/database.js";
import { orderEvents } from "../events/orderEvents.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";

export function createDeliveriesController(db) {
  return {
    list(req, res, next) {
      let rows;
      if (req.user.role === "admin") rows = db.prepare("SELECT d.*,u.name personnel_name,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id ORDER BY d.id").all();
      else if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier) return next(forbidden());
        rows = db.prepare("SELECT d.*,u.name personnel_name,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id WHERE o.supplier_id=? ORDER BY d.id").all(supplier.id);
      } else if (req.user.role === "customer") rows = db.prepare("SELECT d.*,u.name personnel_name,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id WHERE o.customer_id=? ORDER BY d.id").all(req.user.id);
      else if (req.user.role === "delivery") rows = db.prepare("SELECT d.*,u.name personnel_name,o.delivery_address,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id WHERE d.personnel_id=? ORDER BY d.id").all(req.user.id);
      else return next(forbidden());
      res.json(rows);
    },
    availablePersonnel(_req, res) {
      const personnel = db.prepare(`
        SELECT u.id,u.name,u.phone
        FROM users u
        WHERE u.role='delivery' AND u.active=1
          AND NOT EXISTS (
            SELECT 1 FROM deliveries d
            WHERE d.personnel_id=u.id AND d.status IN ('assigned','picked_up','in_transit')
          )
        ORDER BY u.name COLLATE NOCASE
      `).all();
      res.json(personnel);
    },
    assign(req, res, next) {
      const orderId = Number(req.params.orderId);
      const personnelId = Number(req.body.personnelId);
      if (!Number.isInteger(personnelId)) return next(badRequest("personnelId is required"));
      let customerId;
      let orderStatus;
      try {
        runTransaction(db, () => {
          const delivery = db.prepare("SELECT id FROM deliveries WHERE order_id=?").get(orderId);
          if (!delivery) throw notFound("Delivery");
          const order = db.prepare("SELECT customer_id,supplier_id,status FROM orders WHERE id=?").get(orderId);
          if (req.user.role === "supplier") {
            const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
            if (!supplier || order.supplier_id !== supplier.id) throw forbidden();
          }
          const personnel = db.prepare(`
            SELECT u.id FROM users u
            WHERE u.id=? AND u.role='delivery' AND u.active=1
              AND NOT EXISTS (
                SELECT 1 FROM deliveries d
                WHERE d.personnel_id=u.id AND d.order_id<>?
                  AND d.status IN ('assigned','picked_up','in_transit')
              )
          `).get(personnelId, orderId);
          if (!personnel) throw badRequest("Delivery personnel is unavailable or inactive");
          db.prepare("UPDATE deliveries SET personnel_id=?,status='assigned',assigned_at=CURRENT_TIMESTAMP WHERE order_id=?").run(personnelId, orderId);
          orderStatus = order.status === "pending" ? "confirmed" : order.status;
          db.prepare("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(orderStatus, orderId);
          customerId = order.customer_id;
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", { db, orderId, customerId, status: orderStatus });
      res.json(db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId));
    },
    updateStatus(req, res, next) {
      const orderId = Number(req.params.orderId);
      const delivery = db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId);
      if (!delivery) return next(notFound("Delivery"));
      const order = db.prepare("SELECT customer_id,status FROM orders WHERE id=?").get(orderId);
      if (!order) return next(notFound("Order"));
      if (req.user.role === "delivery" && delivery.personnel_id !== req.user.id) return next(forbidden());
      if (req.user.role === "customer") {
        if (order.customer_id !== req.user.id) return next(forbidden());
        if (req.body.status !== "delivered") return next(forbidden());
        if (!["assigned", "picked_up", "in_transit"].includes(delivery.status)) {
          return next(badRequest("Only active deliveries can be confirmed as delivered"));
        }
      }
      if (!["picked_up", "in_transit", "delivered", "failed"].includes(req.body.status)) return next(badRequest("Invalid delivery status"));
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
