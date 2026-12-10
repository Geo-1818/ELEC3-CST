import { validateOrderItems, calculateOrderTotals, transitionOrder } from "../services/orderService.js";
import { geocodeAddress } from "../services/externalService.js";
import { runTransaction } from "../db/database.js";
import { orderEvents } from "../events/orderEvents.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";

export function createOrdersController(db) {
  return {
    async create(req, res, next) {
      try {
        validateOrderItems(req.body.items);
        if (!req.body.deliveryAddress?.trim()) throw badRequest("Delivery address is required");
        const idempotencyKey = String(req.headers["idempotency-key"] || req.body.idempotencyKey || "").trim();
        const scopeKey = idempotencyKey ? `${req.user.id}:${idempotencyKey}` : null;
        if (scopeKey) {
          const existing = db.prepare("SELECT order_id FROM idempotency_requests WHERE scope_key=?").get(scopeKey);
          if (existing) return res.status(200).json(db.prepare("SELECT * FROM orders WHERE id=?").get(existing.order_id));
        }
        const prepared = req.body.items.map((item) => {
          const product = db.prepare("SELECT p.*,i.quantity FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=? AND p.active=1").get(item.productId);
          if (!product) throw badRequest(`Product ${item.productId} not found`);
          if (product.quantity < item.quantity) throw badRequest(`Insufficient stock for ${product.name}`);
          return { ...item, unitPrice: product.price, supplierId: product.supplier_id };
        });
        const supplierIds = [...new Set(prepared.map((item) => item.supplierId))];
        if (supplierIds.length !== 1) throw badRequest("All items must come from the same supplier");
        const totals = calculateOrderTotals(prepared, req.body.deliveryFee);
        let coordinates = null;
        try { coordinates = await geocodeAddress(req.body.deliveryAddress); }
        catch { coordinates = null; }
        const orderId = runTransaction(db, () => {
          const result = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address,latitude,longitude,subtotal,delivery_fee,total) VALUES (?,?,?,?,?,?,?,?,?)")
            .run(req.user.id, supplierIds[0], "pending", req.body.deliveryAddress.trim(), coordinates?.latitude || null, coordinates?.longitude || null, totals.subtotal, totals.deliveryFee, totals.total);
          const newOrderId = Number(result.lastInsertRowid);
          const insertItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
          prepared.forEach((item) => insertItem.run(newOrderId, item.productId, item.quantity, item.unitPrice, item.quantity * item.unitPrice));
          db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?, 'pending')").run(newOrderId);
          db.prepare("INSERT INTO payments (order_id,provider,amount,currency,status) VALUES (?, 'xendit', ?, 'PHP', 'pending')").run(newOrderId, totals.total);
          if (scopeKey) db.prepare("INSERT INTO idempotency_requests (scope_key,order_id) VALUES (?,?)").run(scopeKey, newOrderId);
          return newOrderId;
        });
        res.status(201).json(db.prepare("SELECT * FROM orders WHERE id=?").get(orderId));
      } catch (error) { next(error); }
    },
    list(req, res) {
      let rows;
      if (req.user.role === "customer") rows = db.prepare("SELECT * FROM orders WHERE customer_id=? ORDER BY id DESC").all(req.user.id);
      else if (req.user.role === "supplier") rows = db.prepare("SELECT o.* FROM orders o JOIN suppliers s ON s.id=o.supplier_id WHERE s.user_id=? ORDER BY o.id DESC").all(req.user.id);
      else rows = db.prepare("SELECT * FROM orders ORDER BY id DESC").all();
      res.json(rows);
    },
    get(req, res, next) {
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(Number(req.params.id));
      if (!order) return next(notFound("Order"));
      if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
      if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier || order.supplier_id !== supplier.id) return next(forbidden());
      }
      const items = db.prepare("SELECT oi.*,p.name FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?").all(order.id);
      res.json({ ...order, items });
    },
    updateStatus(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (!req.body.status) return next(badRequest("Status is required"));
      if (req.user.role === "customer" && (req.body.status !== "cancelled" || order.customer_id !== req.user.id)) return next(forbidden());
      if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier || order.supplier_id !== supplier.id) return next(forbidden());
      }
      const nextStatus = transitionOrder(order.status, req.body.status);
      try {
        runTransaction(db, () => {
          db.prepare("UPDATE orders SET status=?,rejection_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(nextStatus, req.body.rejectionReason || null, id);
          if (nextStatus === "confirmed") {
            const items = db.prepare("SELECT * FROM order_items WHERE order_id=?").all(id);
            const inventory = db.prepare("SELECT quantity FROM inventory WHERE product_id=?");
            const updateInventory = db.prepare("UPDATE inventory SET quantity=?,updated_at=CURRENT_TIMESTAMP WHERE product_id=?");
            const transaction = db.prepare("INSERT INTO inventory_transactions (product_id,user_id,type,quantity,previous_quantity,resulting_quantity,note) VALUES (?,?,?,?,?,?,?)");
            items.forEach((item) => {
              const previous = inventory.get(item.product_id).quantity;
              if (previous < item.quantity) throw badRequest("Insufficient stock during confirmation");
              const resulting = previous - item.quantity;
              updateInventory.run(resulting, item.product_id);
              transaction.run(item.product_id, req.user.id, "OUT", item.quantity, previous, resulting, `Order ${id} confirmed`);
            });
          }
          db.prepare("UPDATE deliveries SET status=? WHERE order_id=?").run(nextStatus === "delivered" ? "delivered" : nextStatus === "in_transit" ? "in_transit" : "pending", id);
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", { db, orderId: id, customerId: order.customer_id, status: nextStatus });
      res.json(db.prepare("SELECT * FROM orders WHERE id=?").get(id));
    },
    remove(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
      if (!["pending", "rejected", "cancelled"].includes(order.status)) return next(badRequest("Only pending or rejected orders can be deleted"));
      db.prepare("DELETE FROM orders WHERE id=?").run(id);
      res.status(204).send();
    }
  };
}
