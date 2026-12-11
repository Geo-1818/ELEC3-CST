import { validateOrderItems, calculateOrderTotals, transitionOrder } from "../services/orderService.js";
import { geocodeAddress } from "../services/externalService.js";
import { runTransaction } from "../db/database.js";
import { orderEvents } from "../events/orderEvents.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";

function changeOrderInventory(db, items, userId, direction, note) {
  const inventory = db.prepare("SELECT i.quantity,p.name FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.product_id=?");
  const updateInventory = db.prepare("UPDATE inventory SET quantity=?,updated_at=CURRENT_TIMESTAMP WHERE product_id=?");
  const transaction = db.prepare("INSERT INTO inventory_transactions (product_id,user_id,type,quantity,previous_quantity,resulting_quantity,note) VALUES (?,?,?,?,?,?,?)");
  for (const item of items) {
    const productId = item.product_id ?? item.productId;
    const current = inventory.get(productId);
    if (!current) throw badRequest("Inventory item not found");
    const resulting = current.quantity + direction * item.quantity;
    if (resulting < 0) throw badRequest(`Insufficient stock for ${current.name}`);
    updateInventory.run(resulting, productId);
    transaction.run(productId, userId, direction < 0 ? "OUT" : "CANCEL_RETURN", item.quantity, current.quantity, resulting, note);
  }
}

export function createOrdersController(db) {
  return {
    async create(req, res, next) {
      try {
        validateOrderItems(req.body.items);
        if (!req.body.deliveryAddress?.trim()) throw badRequest("Delivery address is required");
        const paymentMethod = req.body.paymentMethod ?? "online";
        if (!["cash_on_delivery", "online"].includes(paymentMethod)) throw badRequest("Payment method must be cash_on_delivery or online");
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
          const result = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address,latitude,longitude,subtotal,delivery_fee,total,inventory_deducted) VALUES (?,?,?,?,?,?,?,?,?,1)")
            .run(req.user.id, supplierIds[0], "pending", req.body.deliveryAddress.trim(), coordinates?.latitude || null, coordinates?.longitude || null, totals.subtotal, totals.deliveryFee, totals.total);
          const newOrderId = Number(result.lastInsertRowid);
          const insertItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
          prepared.forEach((item) => insertItem.run(newOrderId, item.productId, item.quantity, item.unitPrice, item.quantity * item.unitPrice));
          changeOrderInventory(db, prepared, req.user.id, -1, `Order ${newOrderId} placed`);
          db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?, 'pending')").run(newOrderId);
          const provider = paymentMethod === "cash_on_delivery" ? "cash_on_delivery" : "xendit";
          db.prepare("INSERT INTO payments (order_id,provider,amount,currency,status) VALUES (?, ?, ?, 'PHP', 'pending')").run(newOrderId, provider, totals.total);
          if (scopeKey) db.prepare("INSERT INTO idempotency_requests (scope_key,order_id) VALUES (?,?)").run(scopeKey, newOrderId);
          return newOrderId;
        });
        orderEvents.emit("order:created", {
          db,
          orderId,
          customerId: req.user.id,
          supplierId: supplierIds[0]
        });
        res.status(201).json(db.prepare("SELECT * FROM orders WHERE id=?").get(orderId));
      } catch (error) { next(error); }
    },
    list(req, res) {
      let rows;
      if (req.user.role === "customer") rows = db.prepare("SELECT o.*,d.status AS delivery_status FROM orders o LEFT JOIN deliveries d ON d.order_id=o.id WHERE o.customer_id=? ORDER BY o.id DESC").all(req.user.id);
      else if (req.user.role === "supplier") rows = db.prepare("SELECT o.*,d.status AS delivery_status FROM orders o JOIN suppliers s ON s.id=o.supplier_id LEFT JOIN deliveries d ON d.order_id=o.id WHERE s.user_id=? ORDER BY o.id DESC").all(req.user.id);
      else if (req.user.role === "delivery") rows = db.prepare("SELECT o.*,d.status AS delivery_status FROM orders o JOIN deliveries d ON d.order_id=o.id WHERE d.personnel_id=? ORDER BY o.id DESC").all(req.user.id);
      else rows = db.prepare("SELECT o.*,d.status AS delivery_status FROM orders o LEFT JOIN deliveries d ON d.order_id=o.id ORDER BY o.id DESC").all();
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
      const delivery = db.prepare("SELECT personnel_id,status FROM deliveries WHERE order_id=?").get(order.id);
      if (req.user.role === "delivery" && (!delivery || delivery.personnel_id !== req.user.id)) return next(forbidden());
      const items = db.prepare("SELECT oi.*,p.name FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?").all(order.id);
      const payment = db.prepare("SELECT provider,status,payment_channel FROM payments WHERE order_id=?").get(order.id);
      const method = payment?.provider === "cash_on_delivery" ? "cash_on_delivery" : "online";
      res.json({
        ...order,
        items,
        delivery: delivery || null,
        payment: payment ? { method, status: payment.status, channel: payment.payment_channel } : null
      });
    },
    updateStatus(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (!req.body.status) return next(badRequest("Status is required"));
      if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier || order.supplier_id !== supplier.id) return next(forbidden());
      }
      const nextStatus = transitionOrder(order.status, req.body.status);
      if (["assigned", "in_transit", "delivered"].includes(nextStatus)) {
        return next(badRequest("Update delivery progress through the deliveries endpoint"));
      }
      if (req.user.role === "supplier" && !["preparing", "ready"].includes(nextStatus)) {
        return next(forbidden());
      }
      const previousRiderId = ["rejected", "cancelled"].includes(nextStatus)
        ? db.prepare("SELECT personnel_id FROM deliveries WHERE order_id=?").get(id)?.personnel_id
        : null;
      try {
        runTransaction(db, () => {
          let inventoryDeducted = Number(order.inventory_deducted) === 1;
          if (nextStatus === "confirmed" && !inventoryDeducted) {
            const items = db.prepare("SELECT * FROM order_items WHERE order_id=?").all(id);
            changeOrderInventory(db, items, req.user.id, -1, `Order ${id} confirmed`);
            inventoryDeducted = true;
          } else if (["rejected", "cancelled"].includes(nextStatus) && inventoryDeducted) {
            const items = db.prepare("SELECT * FROM order_items WHERE order_id=?").all(id);
            changeOrderInventory(db, items, req.user.id, 1, `Order ${id} ${nextStatus}`);
            inventoryDeducted = false;
          }
          db.prepare("UPDATE orders SET status=?,rejection_reason=?,inventory_deducted=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
            .run(nextStatus, req.body.rejectionReason || null, inventoryDeducted ? 1 : 0, id);
          if (["rejected", "cancelled"].includes(nextStatus)) {
            db.prepare("UPDATE deliveries SET status='pending',personnel_id=NULL,assigned_at=NULL WHERE order_id=?").run(id);
            db.prepare("UPDATE payments SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND status='pending'").run(id);
          } else if (nextStatus === "in_transit" || nextStatus === "delivered") {
            db.prepare("UPDATE deliveries SET status=?,delivered_at=? WHERE order_id=?")
              .run(nextStatus, nextStatus === "delivered" ? new Date().toISOString() : null, id);
          }
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", {
        db,
        orderId: id,
        customerId: order.customer_id,
        supplierId: order.supplier_id,
        status: nextStatus,
        actorRole: req.user.role
      });
      if (previousRiderId) {
        orderEvents.emit("delivery:cancelled", { db, orderId: id, personnelId: previousRiderId });
      }
      res.json(db.prepare("SELECT * FROM orders WHERE id=?").get(id));
    },
    remove(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (!["pending", "rejected", "cancelled"].includes(order.status)) return next(badRequest("Only pending or rejected orders can be deleted"));
      runTransaction(db, () => {
        if (Number(order.inventory_deducted) === 1) {
          const items = db.prepare("SELECT * FROM order_items WHERE order_id=?").all(id);
          changeOrderInventory(db, items, req.user.id, 1, `Order ${id} deleted`);
        }
        db.prepare("DELETE FROM payments WHERE order_id=?").run(id);
        db.prepare("DELETE FROM deliveries WHERE order_id=?").run(id);
        db.prepare("DELETE FROM orders WHERE id=?").run(id);
      });
      res.status(204).send();
    }
  };
}
