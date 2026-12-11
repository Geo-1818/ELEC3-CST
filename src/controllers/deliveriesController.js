import { runTransaction } from "../db/database.js";
import { orderEvents, recordStatusHistory } from "../events/orderEvents.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";

export function createDeliveriesController(db) {
  return {
    list(req, res, next) {
      let rows;
      if (req.user.role === "admin") rows = db.prepare("SELECT d.*,u.name personnel_name,o.customer_id,o.supplier_id,o.delivery_address,o.status order_status,c.name customer_name,c.phone customer_phone,p.provider payment_method,p.status payment_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id LEFT JOIN users c ON c.id=o.customer_id LEFT JOIN payments p ON p.order_id=o.id ORDER BY d.id").all();
      else if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier) return next(forbidden());
        rows = db.prepare(`
          SELECT d.*,u.name personnel_name,o.customer_id,? supplier_id,o.delivery_address,
            o.status order_status,p.provider payment_method,p.status payment_status
          FROM deliveries d
          JOIN orders o ON o.id=d.order_id
          LEFT JOIN users u ON u.id=d.personnel_id
          LEFT JOIN payments p ON p.order_id=o.id
          WHERE EXISTS (
            SELECT 1 FROM order_supplier_fulfillments f
            WHERE f.order_id=o.id AND f.assigned_supplier_id=?
          )
          ORDER BY d.id
        `).all(supplier.id, supplier.id);
      } else if (req.user.role === "customer") rows = db.prepare("SELECT d.*,u.name personnel_name,o.delivery_address,o.status order_status,p.provider payment_method,p.status payment_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id LEFT JOIN payments p ON p.order_id=o.id WHERE o.customer_id=? ORDER BY d.id").all(req.user.id);
      else if (req.user.role === "delivery") rows = db.prepare("SELECT d.*,u.name personnel_name,o.delivery_address,o.status order_status,c.name customer_name,c.phone customer_phone,p.provider payment_method,p.status payment_status FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN users u ON u.id=d.personnel_id LEFT JOIN users c ON c.id=o.customer_id LEFT JOIN payments p ON p.order_id=o.id WHERE d.personnel_id=? ORDER BY d.id").all(req.user.id);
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
          const delivery = db.prepare("SELECT status,personnel_id FROM deliveries WHERE order_id=?").get(orderId);
          if (!delivery) throw notFound("Delivery");
          const order = db.prepare("SELECT customer_id,supplier_id,status FROM orders WHERE id=?").get(orderId);
          if (!order) throw notFound("Order");
          if (order.status !== "ready") {
            throw badRequest("The order must be ready for dispatch before assigning a rider");
          }
          if (delivery.status !== "pending" || delivery.personnel_id !== null) {
            throw badRequest("This delivery is already assigned or in progress");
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
          const assignment = db.prepare("UPDATE deliveries SET personnel_id=?,status='assigned',assigned_at=CURRENT_TIMESTAMP WHERE order_id=? AND status='pending' AND personnel_id IS NULL")
            .run(personnelId, orderId);
          if (assignment.changes !== 1) throw badRequest("This delivery is already assigned or in progress");
          orderStatus = "assigned";
          const updated = db.prepare("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ready'").run(orderStatus, orderId);
          if (updated.changes !== 1) throw badRequest("Order status has already changed");
          recordStatusHistory(db, { orderId, previousStatus: order.status, newStatus: orderStatus, user: req.user, remarks: "Delivery personnel assigned" });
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
      if (req.user.role !== "delivery" || delivery.personnel_id !== req.user.id) return next(forbidden());
      if (["cancelled", "rejected", "delivered"].includes(order.status)) {
        return next(badRequest("This order is no longer active"));
      }
      const nextStatus = req.body.status;
      const allowedStatus = (order.status === "assigned" && nextStatus === "in_transit")
        || (order.status === "in_transit" && nextStatus === "awaiting_receipt_confirmation");
      if (!allowedStatus) return next(badRequest(`Cannot change order status from ${order.status} to ${nextStatus}`));
      if ((order.status === "assigned" && delivery.status !== "assigned")
        || (order.status === "in_transit" && delivery.status !== "in_transit")) {
        return next(badRequest("Delivery progress is inconsistent with the order status"));
      }
      try {
        runTransaction(db, () => {
          if (nextStatus === "in_transit") {
            const pickedUp = db.prepare("UPDATE deliveries SET status='in_transit' WHERE order_id=? AND status='assigned'").run(orderId);
            if (pickedUp.changes !== 1) throw badRequest("Pickup has already been confirmed");
          }
          const updated = db.prepare("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?")
            .run(nextStatus, orderId, order.status);
          if (updated.changes !== 1) throw badRequest("Order status has already changed");
          recordStatusHistory(db, {
            orderId,
            previousStatus: order.status,
            newStatus: nextStatus,
            user: req.user,
            remarks: nextStatus === "in_transit" ? "Delivery personnel confirmed pickup" : "Customer receipt confirmation requested"
          });
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", { db, orderId, customerId: order.customer_id, status: nextStatus });
      res.json(db.prepare("SELECT d.*,o.status order_status FROM deliveries d JOIN orders o ON o.id=d.order_id WHERE d.order_id=?").get(orderId));
    },
    submitProof(req, res, next) {
      const orderId = Number(req.params.orderId);
      const delivery = db.prepare("SELECT * FROM deliveries WHERE order_id=?").get(orderId);
      if (!delivery) return next(notFound("Delivery"));
      if (req.user.role !== "delivery" || delivery.personnel_id !== req.user.id) return next(forbidden());
      const order = db.prepare("SELECT status FROM orders WHERE id=?").get(orderId);
      if (order.status !== "awaiting_receipt_confirmation") return next(badRequest("Proof can only be submitted while awaiting receipt confirmation"));
      const proof = typeof req.body.proof === "string" ? req.body.proof.trim() : "";
      const remarks = typeof req.body.remarks === "string" ? req.body.remarks.trim() : "";
      if (!proof) return next(badRequest("A delivery photo or proof description is required"));
      if (proof.length > 900000 || remarks.length > 1000) return next(badRequest("Proof or remarks are too large"));
      if (proof.startsWith("data:") && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(proof)) {
        return next(badRequest("Proof image must be a JPEG, PNG, or WebP data URL"));
      }
      try {
        const result = db.prepare("INSERT INTO order_delivery_proofs (order_id,submitted_by,proof,remarks) VALUES (?,?,?,?)")
          .run(orderId, req.user.id, proof, remarks || null);
        orderEvents.emit("order:proofSubmitted", { db, orderId, proofId: Number(result.lastInsertRowid) });
      } catch (error) { return next(error); }
      res.status(201).json({ orderId, submitted: true });
    },
    verifyProof(req, res, next) {
      const orderId = Number(req.params.orderId);
      const order = db.prepare("SELECT customer_id,status FROM orders WHERE id=?").get(orderId);
      if (!order) return next(notFound("Order"));
      if (order.status !== "awaiting_receipt_confirmation") return next(badRequest("Order is not awaiting receipt confirmation"));
      const proof = db.prepare("SELECT id FROM order_delivery_proofs WHERE order_id=? AND verified_at IS NULL ORDER BY id DESC LIMIT 1").get(orderId);
      if (!proof) return next(badRequest("A valid, unverified proof of delivery is required"));
      const verifiedAt = new Date().toISOString();
      try {
        runTransaction(db, () => {
          const updated = db.prepare("UPDATE orders SET status='delivered',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='awaiting_receipt_confirmation'").run(orderId);
          if (updated.changes !== 1) throw badRequest("Order delivery has already been verified");
          db.prepare("UPDATE deliveries SET status='delivered',delivered_at=? WHERE order_id=?").run(verifiedAt, orderId);
          db.prepare("UPDATE order_delivery_proofs SET verified_by=?,verified_at=? WHERE id=? AND verified_at IS NULL")
            .run(req.user.id, verifiedAt, proof.id);
          recordStatusHistory(db, {
            orderId,
            previousStatus: order.status,
            newStatus: "delivered",
            user: req.user,
            remarks: `Delivery verified using proof #${proof.id}`
          });
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", { db, orderId, customerId: order.customer_id, status: "delivered" });
      res.json({ orderId, status: "delivered", verifiedBy: req.user.id, verifiedAt });
    }
  };
}
