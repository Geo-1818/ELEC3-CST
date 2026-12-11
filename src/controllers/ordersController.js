import { validateOrderItems, calculateOrderTotals, transitionOrder } from "../services/orderService.js";
import { geocodeAddress } from "../services/externalService.js";
import { runTransaction } from "../db/database.js";
import { orderEvents, recordPaymentHistory, recordStatusHistory } from "../events/orderEvents.js";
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

function fulfillmentStatusForOrder(status) {
  if (["assigned", "in_transit", "awaiting_receipt_confirmation", "delivered"].includes(status)) return "ready";
  return status;
}

function recordSupplierFulfillmentHistory(db, { orderId, supplierId, previousStatus, newStatus, user, remarks = null }) {
  db.prepare(`
    INSERT INTO order_supplier_fulfillment_history
      (order_id,supplier_id,previous_status,new_status,updated_by_id,updated_by_role,remarks)
    VALUES (?,?,?,?,?,?,?)
  `).run(orderId, supplierId, previousStatus ?? null, newStatus, user?.id ?? null, user?.role || "system", remarks);
}

function ensureOrderSupplierFulfillments(db, order) {
  if (db.prepare("SELECT 1 FROM order_supplier_fulfillments WHERE order_id=? LIMIT 1").get(order.id)) return;
  const suppliers = db.prepare(`
    SELECT DISTINCT p.supplier_id
    FROM order_items oi
    JOIN products p ON p.id=oi.product_id
    WHERE oi.order_id=?
    ORDER BY p.supplier_id
  `).all(order.id);
  if (!suppliers.length && order.supplier_id !== null) suppliers.push({ supplier_id: order.supplier_id });
  const status = fulfillmentStatusForOrder(order.status);
  const insert = db.prepare("INSERT OR IGNORE INTO order_supplier_fulfillments (order_id,supplier_id,assigned_supplier_id,status) VALUES (?,?,?,?)");
  for (const supplier of suppliers) {
    insert.run(order.id, supplier.supplier_id, supplier.supplier_id, status);
    recordSupplierFulfillmentHistory(db, {
      orderId: order.id,
      supplierId: supplier.supplier_id,
      previousStatus: null,
      newStatus: status,
      user: null,
      remarks: "Supplier fulfillment initialized"
    });
  }
}

function setSupplierFulfillmentStatuses(db, orderId, status, user, remarks) {
  const fulfillments = db.prepare("SELECT supplier_id,status FROM order_supplier_fulfillments WHERE order_id=?").all(orderId);
  const update = db.prepare(`
    UPDATE order_supplier_fulfillments
    SET status=?,updated_at=CURRENT_TIMESTAMP
    WHERE order_id=? AND supplier_id=? AND status=?
  `);
  for (const fulfillment of fulfillments) {
    if (fulfillment.status === status) continue;
    const result = update.run(status, orderId, fulfillment.supplier_id, fulfillment.status);
    if (result.changes !== 1) throw badRequest("Supplier fulfillment status has already changed");
    recordSupplierFulfillmentHistory(db, {
      orderId,
      supplierId: fulfillment.supplier_id,
      previousStatus: fulfillment.status,
      newStatus: status,
      user,
      remarks
    });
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
        const totals = calculateOrderTotals(prepared, req.body.deliveryFee);
        let coordinates = null;
        try { coordinates = await geocodeAddress(req.body.deliveryAddress); }
        catch { coordinates = null; }
        const orderId = runTransaction(db, () => {
          const result = db.prepare("INSERT INTO orders (customer_id,supplier_id,status,delivery_address,latitude,longitude,subtotal,delivery_fee,total,inventory_deducted) VALUES (?,?,?,?,?,?,?,?,?,1)")
            .run(req.user.id, supplierIds.length === 1 ? supplierIds[0] : null, "pending", req.body.deliveryAddress.trim(), coordinates?.latitude || null, coordinates?.longitude || null, totals.subtotal, totals.deliveryFee, totals.total);
          const newOrderId = Number(result.lastInsertRowid);
          recordStatusHistory(db, { orderId: newOrderId, previousStatus: null, newStatus: "pending", user: req.user, remarks: "Order placed" });
          const insertItem = db.prepare("INSERT INTO order_items (order_id,product_id,quantity,unit_price,subtotal) VALUES (?,?,?,?,?)");
          prepared.forEach((item) => insertItem.run(newOrderId, item.productId, item.quantity, item.unitPrice, item.quantity * item.unitPrice));
          const insertFulfillment = db.prepare("INSERT INTO order_supplier_fulfillments (order_id,supplier_id,assigned_supplier_id,status) VALUES (?,?,?,'pending')");
          for (const supplierId of supplierIds) {
            insertFulfillment.run(newOrderId, supplierId, supplierId);
            recordSupplierFulfillmentHistory(db, {
              orderId: newOrderId,
              supplierId,
              previousStatus: null,
              newStatus: "pending",
              user: req.user,
              remarks: "Order placed"
            });
          }
          changeOrderInventory(db, prepared, req.user.id, -1, `Order ${newOrderId} placed`);
          db.prepare("INSERT INTO deliveries (order_id,status) VALUES (?, 'pending')").run(newOrderId);
          const provider = paymentMethod === "cash_on_delivery" ? "cash_on_delivery" : "xendit";
          const payment = db.prepare("INSERT INTO payments (order_id,provider,amount,currency,status) VALUES (?, ?, ?, 'PHP', 'pending')").run(newOrderId, provider, totals.total);
          recordPaymentHistory(db, {
            paymentId: Number(payment.lastInsertRowid),
            previousStatus: null,
            newStatus: "pending",
            user: req.user,
            source: "order",
            remarks: "Payment record created"
          });
          if (scopeKey) db.prepare("INSERT INTO idempotency_requests (scope_key,order_id) VALUES (?,?)").run(scopeKey, newOrderId);
          return newOrderId;
        });
        orderEvents.emit("order:created", { db, orderId, customerId: req.user.id });
        res.status(201).json(db.prepare("SELECT * FROM orders WHERE id=?").get(orderId));
      } catch (error) { next(error); }
    },
    list(req, res) {
      let rows;
      const select = `
        SELECT o.*,d.status AS delivery_status,p.provider AS payment_provider,
          p.payment_channel,p.status AS payment_status
        FROM orders o
        LEFT JOIN deliveries d ON d.order_id=o.id
        LEFT JOIN payments p ON p.order_id=o.id
      `;
      if (req.user.role === "customer") rows = db.prepare(`${select} WHERE o.customer_id=? ORDER BY o.updated_at DESC,o.id DESC`).all(req.user.id);
      else if (req.user.role === "supplier") {
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier) return res.json([]);
        rows = db.prepare(`
          SELECT o.*,d.status AS delivery_status,p.provider AS payment_provider,
          p.payment_channel,p.status AS payment_status,
          MIN(f.status) AS supplier_fulfillment_status,
            (SELECT COALESCE(SUM(oi.subtotal),0)
            FROM order_items oi
            JOIN products product ON product.id=oi.product_id
            JOIN order_supplier_fulfillments assigned_group
              ON assigned_group.order_id=oi.order_id AND assigned_group.supplier_id=product.supplier_id
            WHERE oi.order_id=o.id AND assigned_group.assigned_supplier_id=?) AS supplier_subtotal,
            (SELECT COUNT(*) FROM order_supplier_fulfillments all_fulfillments
              WHERE all_fulfillments.order_id=o.id) AS fulfillment_supplier_count
          FROM order_supplier_fulfillments f
          JOIN orders o ON o.id=f.order_id
          LEFT JOIN deliveries d ON d.order_id=o.id
          LEFT JOIN payments p ON p.order_id=o.id
          WHERE f.assigned_supplier_id=?
          GROUP BY o.id
          ORDER BY o.updated_at DESC,o.id DESC
        `).all(supplier.id, supplier.id).map((order) => {
          const supplierSubtotal = Number(order.supplier_subtotal);
          const supplierDeliveryFee = Number(order.fulfillment_supplier_count) === 1 ? Number(order.delivery_fee) : 0;
          return {
            ...order,
            supplier_id: supplier.id,
            subtotal: supplierSubtotal,
            delivery_fee: supplierDeliveryFee,
            total: supplierSubtotal + supplierDeliveryFee
          };
        });
      }
      else if (req.user.role === "delivery") rows = db.prepare(`${select} JOIN deliveries assigned_delivery ON assigned_delivery.order_id=o.id WHERE assigned_delivery.personnel_id=? ORDER BY o.updated_at DESC,o.id DESC`).all(req.user.id);
      else rows = db.prepare(`${select} ORDER BY o.updated_at DESC,o.id DESC`).all();
      res.json(rows);
    },
    get(req, res, next) {
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(Number(req.params.id));
      if (!order) return next(notFound("Order"));
      if (req.user.role === "customer" && order.customer_id !== req.user.id) return next(forbidden());
      if (req.user.role === "admin" && order.status === "pending") ensureOrderSupplierFulfillments(db, order);
      let supplier = null;
      let supplierFulfillment = null;
      if (req.user.role === "supplier") {
        supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier) return next(forbidden());
        supplierFulfillment = db.prepare(`
          SELECT MIN(status) status,COUNT(*) group_count
          FROM order_supplier_fulfillments WHERE order_id=? AND assigned_supplier_id=?
        `).get(order.id, supplier.id);
        if (!supplierFulfillment?.group_count) return next(forbidden());
      }
      const delivery = db.prepare("SELECT d.*,u.name personnel_name,u.phone personnel_phone FROM deliveries d LEFT JOIN users u ON u.id=d.personnel_id WHERE d.order_id=?").get(order.id);
      if (req.user.role === "delivery" && (!delivery || delivery.personnel_id !== req.user.id)) return next(forbidden());
      const customer = ["admin", "delivery"].includes(req.user.role)
        ? db.prepare("SELECT name,phone FROM users WHERE id=?").get(order.customer_id)
        : null;
      const items = supplier
        ? db.prepare(`
          SELECT oi.*,p.name FROM order_items oi JOIN products p ON p.id=oi.product_id
          JOIN order_supplier_fulfillments f ON f.order_id=oi.order_id AND f.supplier_id=p.supplier_id
          WHERE oi.order_id=? AND f.assigned_supplier_id=? ORDER BY oi.id
        `).all(order.id, supplier.id)
        : db.prepare("SELECT oi.*,p.name FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=? ORDER BY oi.id").all(order.id);
      const supplierSubtotal = items.reduce((sum, item) => sum + Number(item.subtotal), 0);
      const fulfillmentCount = db.prepare("SELECT COUNT(*) count FROM order_supplier_fulfillments WHERE order_id=?").get(order.id).count;
      const supplierDeliveryFee = supplier && Number(fulfillmentCount) === 1 ? Number(order.delivery_fee) : 0;
      const supplierFulfillments = db.prepare(`
        SELECT f.supplier_id,f.assigned_supplier_id,f.status,
          assigned.business_name,
          source.business_name source_business_name,
          (SELECT COALESCE(SUM(oi.subtotal),0)
            FROM order_items oi JOIN products p ON p.id=oi.product_id
            WHERE oi.order_id=f.order_id AND p.supplier_id=f.supplier_id) AS subtotal
        FROM order_supplier_fulfillments f
        JOIN suppliers assigned ON assigned.id=f.assigned_supplier_id
        JOIN suppliers source ON source.id=f.supplier_id
        WHERE f.order_id=? ${supplier ? "AND f.assigned_supplier_id=?" : ""}
        ORDER BY assigned.business_name COLLATE NOCASE,source.business_name COLLATE NOCASE
      `).all(...(supplier ? [order.id, supplier.id] : [order.id]));
      const supplierFulfillmentHistory = db.prepare(`
        SELECT h.*,s.business_name,u.name updated_by_name
        FROM order_supplier_fulfillment_history h
        JOIN suppliers s ON s.id=h.supplier_id
        LEFT JOIN users u ON u.id=h.updated_by_id
        JOIN order_supplier_fulfillments f ON f.order_id=h.order_id AND f.supplier_id=h.supplier_id
        WHERE h.order_id=? ${supplier ? "AND f.assigned_supplier_id=?" : ""}
        ORDER BY h.id
      `).all(...(supplier ? [order.id, supplier.id] : [order.id]));
      const payment = db.prepare(`
        SELECT provider,status,payment_channel,amount,currency,provider_reference,verified_by,verified_at,refund_reference,refunded_at
        FROM payments WHERE order_id=?
      `).get(order.id);
      const history = supplier ? db.prepare(`
        SELECT h.*,u.name updated_by_name
        FROM order_status_history h LEFT JOIN users u ON u.id=h.updated_by_id
        WHERE h.order_id=? AND (h.updated_by_role<>'supplier' OR h.updated_by_id=?)
        ORDER BY h.id
      `).all(order.id, req.user.id) : db.prepare(`
        SELECT h.*,u.name updated_by_name
        FROM order_status_history h LEFT JOIN users u ON u.id=h.updated_by_id
        WHERE h.order_id=? ORDER BY h.id
      `).all(order.id);
      const canViewDeliveryEvidence = ["admin", "delivery", "customer"].includes(req.user.role);
      const proofs = canViewDeliveryEvidence ? db.prepare(`
        SELECT p.id,p.submitted_by,p.proof,p.remarks,p.verified_by,p.verified_at,p.created_at,
          submitter.name submitted_by_name,verifier.name verified_by_name
        FROM order_delivery_proofs p
        JOIN users submitter ON submitter.id=p.submitted_by
        LEFT JOIN users verifier ON verifier.id=p.verified_by
        WHERE p.order_id=? ORDER BY p.id DESC
      `).all(order.id) : [];
      const confirmationReports = canViewDeliveryEvidence ? db.prepare(`
        SELECT a.details,a.created_at,u.name customer_name
        FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id
        WHERE a.entity_type='order' AND a.entity_id=? AND a.action='delivery_not_received'
        ORDER BY a.id DESC
      `).all(order.id) : [];
      const cancellationRequest = db.prepare(`
        SELECT c.*,requester.name requested_by_name,decider.name decided_by_name
        FROM order_cancellation_requests c
        JOIN users requester ON requester.id=c.requested_by_id
        LEFT JOIN users decider ON decider.id=c.decided_by
        WHERE c.order_id=?
      `).get(order.id) || null;
      const cancellationHistory = db.prepare(`
        SELECT a.action,a.details,a.created_at,u.name actor_name
        FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id
        WHERE a.entity_type='order' AND a.entity_id=?
          AND (a.action LIKE 'cancellation_%' OR a.action='order_cancelled_directly')
        ORDER BY a.id DESC
      `).all(order.id);
      const canViewPaymentProof = ["admin", "customer"].includes(req.user.role);
      const paymentVerifications = canViewPaymentProof ? db.prepare(`
        SELECT v.*,submitter.name submitted_by_name,decider.name decided_by_name
        FROM payment_verification_requests v
        JOIN users submitter ON submitter.id=v.submitted_by
        LEFT JOIN users decider ON decider.id=v.decided_by
        WHERE v.order_id=? ORDER BY v.id DESC
      `).all(order.id) : [];
      const paymentHistory = canViewPaymentProof ? db.prepare(`
        SELECT h.*,u.name changed_by_name
        FROM payment_status_history h LEFT JOIN users u ON u.id=h.changed_by_id
        WHERE h.payment_id=(SELECT id FROM payments WHERE order_id=?) ORDER BY h.id
      `).all(order.id) : [];
      const method = payment?.provider === "cash_on_delivery" ? "cash_on_delivery" : "online";
      const canViewPaymentReference = ["admin", "customer"].includes(req.user.role);
      const responseOrder = supplier
        ? {
          ...order,
          supplier_id: supplier.id,
          supplier_fulfillment_status: supplierFulfillment.status,
          supplier_subtotal: supplierSubtotal,
          fulfillment_supplier_count: Number(fulfillmentCount),
          subtotal: supplierSubtotal,
          delivery_fee: supplierDeliveryFee,
          total: supplierSubtotal + supplierDeliveryFee
        }
        : order;
      res.json({
        ...responseOrder,
        items,
        supplierFulfillments,
        supplierFulfillmentHistory,
        customer: customer || null,
        delivery: delivery || null,
        payment: payment ? {
          method, status: payment.status, channel: payment.payment_channel,
          amount: supplier ? supplierSubtotal + supplierDeliveryFee : payment.amount,
          currency: payment.currency,
          ...(canViewPaymentReference ? {
            reference: payment.provider_reference,
            verifiedBy: payment.verified_by,
            verifiedAt: payment.verified_at,
            refundReference: payment.refund_reference,
            refundedAt: payment.refunded_at
          } : {})
        } : null,
        history,
        proofs,
        confirmationReports,
        cancellationRequest,
        cancellationHistory,
        paymentVerifications,
        paymentHistory
      });
    },
    updateStatus(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (!req.body.status) return next(badRequest("Status is required"));
      if (req.user.role === "supplier") {
        if (!["preparing", "ready"].includes(req.body.status)) return next(forbidden());
        const supplier = db.prepare("SELECT id FROM suppliers WHERE user_id=?").get(req.user.id);
        if (!supplier) return next(forbidden());
        const fulfillments = db.prepare(`
          SELECT supplier_id,status FROM order_supplier_fulfillments
          WHERE order_id=? AND assigned_supplier_id=?
        `).all(id, supplier.id);
        if (!fulfillments.length) return next(forbidden());
        const expectedStatus = req.body.status === "preparing" ? "confirmed" : "preparing";
        const invalidFulfillment = fulfillments.find((fulfillment) => fulfillment.status !== expectedStatus);
        if (invalidFulfillment) {
          return next(badRequest(`Cannot change supplier fulfillment from ${invalidFulfillment.status} to ${req.body.status}`));
        }
        if ((req.body.status === "preparing" && !["confirmed", "preparing"].includes(order.status))
          || (req.body.status === "ready" && order.status !== "preparing")) {
          return next(badRequest(`Cannot update supplier fulfillment while the order is ${order.status}`));
        }
        let overallStatus = order.status;
        try {
          runTransaction(db, () => {
            const updateFulfillment = db.prepare(`
              UPDATE order_supplier_fulfillments
              SET status=?,updated_at=CURRENT_TIMESTAMP
              WHERE order_id=? AND supplier_id=? AND status=?
            `);
            for (const fulfillment of fulfillments) {
              const updatedFulfillment = updateFulfillment.run(req.body.status, id, fulfillment.supplier_id, fulfillment.status);
              if (updatedFulfillment.changes !== 1) throw badRequest("Supplier fulfillment status has already changed");
              recordSupplierFulfillmentHistory(db, {
                orderId: id,
                supplierId: fulfillment.supplier_id,
                previousStatus: fulfillment.status,
                newStatus: req.body.status,
                user: req.user,
                remarks: req.body.remarks || null
              });
            }
            const readiness = db.prepare(`
              SELECT COUNT(*) total,SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END) ready
              FROM order_supplier_fulfillments WHERE order_id=?
            `).get(id);
            if (req.body.status === "preparing" && order.status === "confirmed") {
              overallStatus = transitionOrder(order.status, "preparing");
            } else if (req.body.status === "ready" && readiness.total > 0 && readiness.ready === readiness.total) {
              overallStatus = transitionOrder(order.status, "ready");
            }
            if (overallStatus !== order.status) {
              const updatedOrder = db.prepare(`
                UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?
              `).run(overallStatus, id, order.status);
              if (updatedOrder.changes !== 1) throw badRequest("Order status has already changed");
              recordStatusHistory(db, {
                orderId: id,
                previousStatus: order.status,
                newStatus: overallStatus,
                user: req.user,
                remarks: overallStatus === "ready" ? "All supplier fulfillments are ready for dispatch" : "Supplier started preparing"
              });
            } else {
              db.prepare("UPDATE orders SET updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?").run(id, order.status);
            }
          });
        } catch (error) { return next(error); }
        if (overallStatus !== order.status) {
          orderEvents.emit("order:statusChanged", {
            db, orderId: id, customerId: order.customer_id, status: overallStatus
          });
        } else {
          orderEvents.emit("order:supplierFulfillmentChanged", {
            db, orderId: id, supplierId: supplier.id, status: req.body.status
          });
        }
        return res.json({
          ...db.prepare("SELECT * FROM orders WHERE id=?").get(id),
          supplier_id: supplier.id,
          supplier_fulfillment_status: req.body.status
        });
      }
      if (req.user.role !== "admin" || !["confirmed", "rejected", "cancelled"].includes(req.body.status)) return next(forbidden());
      const nextStatus = transitionOrder(order.status, req.body.status);
      let supplierAssignments = null;
      if (nextStatus === "confirmed") {
        ensureOrderSupplierFulfillments(db, order);
        const groups = db.prepare(`
          SELECT supplier_id FROM order_supplier_fulfillments WHERE order_id=? ORDER BY supplier_id
        `).all(id);
        if (!groups.length) return next(badRequest("This order has no supplier fulfillment groups to assign"));
        const requested = req.body.supplierAssignments;
        if (!Array.isArray(requested) || requested.length !== groups.length) {
          return next(badRequest("Select an active Supplier for every supplier fulfillment group before confirming"));
        }
        const requestedBySource = new Map();
        for (const assignment of requested) {
          const sourceSupplierId = Number(assignment?.sourceSupplierId);
          const supplierId = Number(assignment?.supplierId);
          if (!Number.isInteger(sourceSupplierId) || !Number.isInteger(supplierId) || requestedBySource.has(sourceSupplierId)) {
            return next(badRequest("Supplier assignments must include one valid selection for each fulfillment group"));
          }
          const activeSupplier = db.prepare(`
            SELECT s.id FROM suppliers s JOIN users u ON u.id=s.user_id
            WHERE s.id=? AND s.active=1 AND u.active=1 AND u.role='supplier'
          `).get(supplierId);
          if (!activeSupplier) return next(badRequest(`Supplier ${supplierId} is inactive or unavailable`));
          requestedBySource.set(sourceSupplierId, supplierId);
        }
        if (groups.some((group) => !requestedBySource.has(group.supplier_id))) {
          return next(badRequest("Supplier assignments do not match this order's fulfillment groups"));
        }
        supplierAssignments = groups.map((group) => ({
          sourceSupplierId: group.supplier_id,
          supplierId: requestedBySource.get(group.supplier_id)
        }));
      }
      const previousDeliveryId = nextStatus === "cancelled"
        ? db.prepare("SELECT personnel_id FROM deliveries WHERE order_id=?").get(id)?.personnel_id
        : null;
      try {
        runTransaction(db, () => {
          ensureOrderSupplierFulfillments(db, order);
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
          if (nextStatus === "confirmed") {
            const assignGroup = db.prepare(`
              UPDATE order_supplier_fulfillments
              SET assigned_supplier_id=?,status='confirmed',updated_at=CURRENT_TIMESTAMP
              WHERE order_id=? AND supplier_id=? AND status='pending'
            `);
            for (const assignment of supplierAssignments) {
              const result = assignGroup.run(assignment.supplierId, id, assignment.sourceSupplierId);
              if (result.changes !== 1) throw badRequest("A supplier fulfillment was already changed");
              const selectedSupplier = db.prepare("SELECT business_name FROM suppliers WHERE id=?").get(assignment.supplierId);
              recordSupplierFulfillmentHistory(db, {
                orderId: id,
                supplierId: assignment.sourceSupplierId,
                previousStatus: "pending",
                newStatus: "confirmed",
                user: req.user,
                remarks: `Order confirmed by Admin; assigned to ${selectedSupplier.business_name} (Supplier #${assignment.supplierId})`
              });
            }
          } else if (["rejected", "cancelled"].includes(nextStatus)) {
            setSupplierFulfillmentStatuses(db, id, nextStatus, req.user, `Order ${nextStatus} by Admin`);
          }
          const legacySupplierId = nextStatus === "confirmed"
            ? supplierAssignments.length === 1 ? supplierAssignments[0].supplierId : null
            : order.supplier_id;
          const updated = db.prepare("UPDATE orders SET supplier_id=?,status=?,rejection_reason=?,inventory_deducted=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?")
            .run(legacySupplierId, nextStatus, req.body.rejectionReason || null, inventoryDeducted ? 1 : 0, id, order.status);
          if (updated.changes !== 1) throw badRequest("Order status has already changed");
          recordStatusHistory(db, {
            orderId: id,
            previousStatus: order.status,
            newStatus: nextStatus,
            user: req.user,
            remarks: req.body.remarks || req.body.rejectionReason || null
          });
          if (["rejected", "cancelled"].includes(nextStatus)) {
            db.prepare("UPDATE deliveries SET status='pending',personnel_id=NULL,assigned_at=NULL WHERE order_id=?").run(id);
            if (nextStatus === "cancelled" && req.user.role === "admin") {
              db.prepare("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details) VALUES (?,?,?,?,?)")
                .run(req.user.id, "order_cancelled_directly", "order", id, req.body.remarks || req.body.rejectionReason || "Admin cancelled order");
            }
          }
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", {
        db, orderId: id, customerId: order.customer_id, status: nextStatus,
        extraUserIds: previousDeliveryId ? [previousDeliveryId] : []
      });
      res.json(db.prepare("SELECT * FROM orders WHERE id=?").get(id));
    },
    requestCancellation(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (order.customer_id !== req.user.id) return next(forbidden());
      if (["delivered", "cancelled", "rejected"].includes(order.status)) {
        return next(badRequest("This order is not eligible for cancellation"));
      }
      const reason = typeof req.body.reason === "string" ? req.body.reason.trim() : "";
      if (!reason || reason.length > 1000) return next(badRequest("A cancellation reason of 1 to 1000 characters is required"));
      if (db.prepare("SELECT id FROM order_cancellation_requests WHERE order_id=?").get(id)) {
        return next(badRequest("A cancellation request already exists for this order"));
      }
      let requestId;
      try {
        const result = db.prepare(`
          INSERT INTO order_cancellation_requests (order_id,customer_id,requested_by_id,requested_by_role,reason,status)
          VALUES (?,?,?,'customer',?,'pending')
        `).run(id, order.customer_id, req.user.id, reason);
        requestId = Number(result.lastInsertRowid);
      } catch (error) { return next(error); }
      orderEvents.emit("order:cancellationRequested", { db, requestId, orderId: id });
      res.status(201).json(db.prepare("SELECT * FROM order_cancellation_requests WHERE id=?").get(requestId));
    },
    listCancellationRequests(_req, res) {
      const requests = db.prepare(`
        SELECT c.id,c.order_id,c.customer_id,c.reason,c.status,c.requested_at,
          customer.name customer_name,o.status order_status,o.total,o.delivery_address
        FROM order_cancellation_requests c
        JOIN orders o ON o.id=c.order_id
        JOIN users customer ON customer.id=c.customer_id
        WHERE c.status='pending' ORDER BY c.requested_at
      `).all();
      res.json(requests);
    },
    decideCancellation(req, res, next) {
      const id = Number(req.params.id);
      const decision = req.body.decision;
      if (!["approved", "rejected"].includes(decision)) return next(badRequest("decision must be approved or rejected"));
      const request = db.prepare("SELECT * FROM order_cancellation_requests WHERE order_id=?").get(id);
      if (!request) return next(notFound("Cancellation request"));
      if (request.status !== "pending") return next(badRequest("This cancellation request has already been decided"));
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (decision === "approved" && ["delivered", "cancelled", "rejected"].includes(order.status)) {
        return next(badRequest("A completed or inactive order cannot be cancelled"));
      }
      const previousDeliveryId = db.prepare("SELECT personnel_id FROM deliveries WHERE order_id=?").get(id)?.personnel_id;
      const decidedAt = new Date().toISOString();
      const decisionRemarks = typeof req.body.remarks === "string" ? req.body.remarks.trim().slice(0, 1000) : null;
      try {
        runTransaction(db, () => {
          const requestUpdate = db.prepare(`
            UPDATE order_cancellation_requests
            SET status=?,decided_by=?,decided_at=?,decision_remarks=?
            WHERE id=? AND status='pending'
          `).run(decision, req.user.id, decidedAt, decisionRemarks, request.id);
          if (requestUpdate.changes !== 1) throw badRequest("This cancellation request has already been decided");
          if (decision === "approved") {
            const nextStatus = transitionOrder(order.status, "cancelled");
            ensureOrderSupplierFulfillments(db, order);
            if (Number(order.inventory_deducted) === 1) {
              const items = db.prepare("SELECT * FROM order_items WHERE order_id=?").all(id);
              changeOrderInventory(db, items, req.user.id, 1, `Order ${id} cancellation approved`);
            }
            setSupplierFulfillmentStatuses(db, id, "cancelled", req.user, `Cancellation approved: ${request.reason}`);
            const updated = db.prepare(`
              UPDATE orders SET status='cancelled',inventory_deducted=0,updated_at=CURRENT_TIMESTAMP
              WHERE id=? AND status=?
            `).run(id, order.status);
            if (updated.changes !== 1) throw badRequest("Order status has already changed");
            db.prepare("UPDATE deliveries SET status='pending',personnel_id=NULL,assigned_at=NULL WHERE order_id=?").run(id);
            recordStatusHistory(db, {
              orderId: id,
              previousStatus: order.status,
              newStatus: nextStatus,
              user: req.user,
              remarks: `Cancellation approved: ${request.reason}`
            });
          }
          db.prepare("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details) VALUES (?,?,?,?,?)")
            .run(req.user.id, `cancellation_${decision}`, "order", id, `${request.reason}${decisionRemarks ? `; ${decisionRemarks}` : ""}`);
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:cancellationDecision", {
        db, requestId: request.id, orderId: id, decision, reason: request.reason, previousDeliveryId
      });
      const updatedRequest = db.prepare("SELECT * FROM order_cancellation_requests WHERE id=?").get(request.id);
      res.json({ request: updatedRequest, order: db.prepare("SELECT * FROM orders WHERE id=?").get(id) });
    },
    confirmReceipt(req, res, next) {
      const id = Number(req.params.id);
      const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
      if (!order) return next(notFound("Order"));
      if (req.user.role !== "customer" || order.customer_id !== req.user.id) return next(forbidden());
      if (order.status !== "awaiting_receipt_confirmation") return next(badRequest("Receipt can only be confirmed while awaiting receipt confirmation"));
      if (typeof req.body.received !== "boolean") return next(badRequest("received must be true or false"));
      if (!req.body.received) {
        db.prepare("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,details) VALUES (?,?,?,?,?)")
          .run(req.user.id, "delivery_not_received", "order", id, "Customer reported that the order has not been received");
        orderEvents.emit("order:deliveryInvestigation", { db, orderId: id });
        return res.json({ orderId: id, status: order.status, received: false });
      }
      const confirmedAt = new Date().toISOString();
      try {
        runTransaction(db, () => {
          const updated = db.prepare("UPDATE orders SET status='delivered',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='awaiting_receipt_confirmation'").run(id);
          if (updated.changes !== 1) throw badRequest("Receipt confirmation has already been processed");
          db.prepare("UPDATE deliveries SET status='delivered',delivered_at=? WHERE order_id=?").run(confirmedAt, id);
          recordStatusHistory(db, {
            orderId: id,
            previousStatus: order.status,
            newStatus: "delivered",
            user: req.user,
            remarks: "Customer confirmed receipt"
          });
        });
      } catch (error) { return next(error); }
      orderEvents.emit("order:statusChanged", { db, orderId: id, customerId: order.customer_id, status: "delivered" });
      res.json({ orderId: id, status: "delivered", received: true, confirmedAt });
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
