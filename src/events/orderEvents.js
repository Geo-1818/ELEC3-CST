import { EventEmitter } from "node:events";

export const orderEvents = new EventEmitter();

function notifyUsers(db, userIds, title, message, dedupeKey, entityType = null, entityId = null) {
  const insert = db.prepare(`
    INSERT INTO notifications (user_id,title,message,dedupe_key,entity_type,entity_id)
    SELECT ?,?,?,?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id=? AND dedupe_key=?)
  `);
  for (const userId of new Set(userIds.filter((id) => id !== null && id !== undefined && Number.isInteger(Number(id))).map(Number))) {
    insert.run(userId, title, message, dedupeKey, entityType, entityId, userId, dedupeKey);
  }
}

function paymentMethodLabel(db, orderId) {
  const payment = db.prepare("SELECT provider,payment_channel FROM payments WHERE order_id=?").get(orderId);
  if (!payment) return "Payment method not recorded";
  if (payment.provider === "cash_on_delivery") return "Cash on delivery";
  const channels = { GCASH: "GCash", PAYMAYA: "Maya", CREDIT_CARD: "Credit/debit card", BANK_TRANSFER: "Bank transfer" };
  const channel = channels[payment.payment_channel];
  return `Xendit online payment${channel ? ` (${channel})` : ""}`;
}

function adminIds(db) {
  return db.prepare("SELECT id FROM users WHERE role='admin' AND active=1").all().map((user) => user.id);
}

function orderSuppliers(db, orderId) {
  const suppliers = db.prepare(`
    SELECT DISTINCT assigned.id supplier_id,assigned.user_id
    FROM order_supplier_fulfillments f
    JOIN suppliers assigned ON assigned.id=f.assigned_supplier_id
    WHERE f.order_id=?
    ORDER BY assigned.id
  `).all(orderId);
  if (suppliers.length) return suppliers;
  const productSuppliers = db.prepare(`
    SELECT DISTINCT s.id supplier_id,s.user_id
    FROM order_items oi
    JOIN products p ON p.id=oi.product_id
    JOIN suppliers s ON s.id=p.supplier_id
    WHERE oi.order_id=?
    ORDER BY s.id
  `).all(orderId);
  if (productSuppliers.length) return productSuppliers;
  const legacySupplier = db.prepare(`
    SELECT s.id supplier_id,s.user_id
    FROM orders o
    JOIN suppliers s ON s.id=o.supplier_id
    WHERE o.id=?
  `).get(orderId);
  return legacySupplier ? [legacySupplier] : [];
}

function supplierOrderItems(db, orderId, supplierId) {
  const assignedItems = db.prepare(`
    SELECT p.name,SUM(oi.quantity) quantity
    FROM order_items oi
    JOIN products p ON p.id=oi.product_id
    JOIN order_supplier_fulfillments f
      ON f.order_id=oi.order_id AND f.supplier_id=p.supplier_id
    WHERE oi.order_id=? AND f.assigned_supplier_id=?
    GROUP BY p.id,p.name
    ORDER BY p.name COLLATE NOCASE
  `).all(orderId, supplierId);
  if (assignedItems.length || db.prepare("SELECT 1 FROM order_supplier_fulfillments WHERE order_id=? LIMIT 1").get(orderId)) {
    return assignedItems;
  }
  return db.prepare(`
    SELECT p.name,SUM(oi.quantity) quantity
    FROM order_items oi
    JOIN products p ON p.id=oi.product_id
    WHERE oi.order_id=? AND p.supplier_id=?
    GROUP BY p.id,p.name
    ORDER BY p.name COLLATE NOCASE
  `).all(orderId, supplierId);
}

function supplierItemSummary(db, orderId, supplierId) {
  const items = supplierOrderItems(db, orderId, supplierId);
  return items.length
    ? ` Items: ${items.map((item) => `${item.name} x ${item.quantity}`).join(", ")}.`
    : "";
}

function orderParticipants(db, orderId) {
  const order = db.prepare(`
    SELECT o.customer_id,d.personnel_id
    FROM orders o
    LEFT JOIN deliveries d ON d.order_id=o.id
    WHERE o.id=?
  `).get(orderId);
  if (!order) return [];
  const supplierUserIds = orderSuppliers(db, orderId).map((supplier) => supplier.user_id);
  return [order.customer_id, ...supplierUserIds, order.personnel_id, ...adminIds(db)];
}

orderEvents.on("order:statusChanged", ({ db, orderId, customerId, status, extraUserIds = [] }) => {
  const participants = orderParticipants(db, orderId);
  if (!participants.length && customerId) participants.push(customerId);
  const suppliers = orderSuppliers(db, orderId);
  const supplierUserIds = suppliers.map((supplier) => supplier.user_id);
  const genericParticipants = status === "confirmed"
    ? participants.filter((id) => !supplierUserIds.includes(id))
    : participants;
  notifyUsers(db, [...genericParticipants, ...extraUserIds], "Order status updated", `Order #${orderId} is now ${status}.`, `order:${orderId}:status:${status}`, "order", orderId);
  if (status === "confirmed") {
    for (const supplier of suppliers) {
      const itemSummary = supplierItemSummary(db, orderId, supplier.supplier_id);
      const paymentMethod = paymentMethodLabel(db, orderId);
      const paymentDetails = paymentMethod === "Payment method not recorded" ? "" : ` Payment method: ${paymentMethod}.`;
      notifyUsers(
        db,
        [supplier.user_id],
        "Order Confirmed",
        `Customer order #${orderId} has been confirmed by Admin. You can now start preparing the order.${itemSummary}${paymentDetails}`,
        `order:${orderId}:supplier-confirmed:${supplier.supplier_id}`,
        "order",
        orderId
      );
    }
  }
});

orderEvents.on("order:supplierFulfillmentChanged", ({ db, orderId, supplierId, status }) => {
  const supplier = db.prepare(`
    SELECT business_name FROM suppliers WHERE id=?
  `).get(supplierId);
  if (!supplier) throw new Error(`Supplier ${supplierId} not found for Order #${orderId}`);
  const itemSummary = supplierItemSummary(db, orderId, supplierId);
  notifyUsers(
    db,
    adminIds(db),
    "Supplier fulfillment updated",
    `${supplier.business_name} marked its portion of Order #${orderId} as ${status}.${itemSummary}`,
    `order:${orderId}:supplier:${supplierId}:status:${status}`,
    "order",
    orderId
  );
});

orderEvents.on("order:deliveryInvestigation", ({ db, orderId }) => {
  const delivery = db.prepare("SELECT personnel_id FROM deliveries WHERE order_id=?").get(orderId);
  notifyUsers(db, [...adminIds(db), delivery?.personnel_id], "Delivery needs investigation", `The customer has not confirmed receipt of Order #${orderId}.`, `order:${orderId}:delivery-investigation`, "order", orderId);
});

orderEvents.on("order:proofSubmitted", ({ db, orderId, proofId }) => {
  notifyUsers(db, adminIds(db), "Delivery proof submitted", `Delivery proof for Order #${orderId} is ready for review.`, `order:${orderId}:proof:${proofId}`, "order", orderId);
});

orderEvents.on("order:created", ({ db, orderId, customerId }) => {
  notifyUsers(db, [customerId], "Order placed", `Your Order #${orderId} is now pending confirmation.`, `order:${orderId}:created`, "order", orderId);
  notifyUsers(db, adminIds(db), "New pending order", `Order #${orderId} is waiting for confirmation.`, `order:${orderId}:created`, "order", orderId);
  for (const supplier of orderSuppliers(db, orderId)) {
    const itemSummary = supplierItemSummary(db, orderId, supplier.supplier_id);
    notifyUsers(
      db,
      [supplier.user_id],
      "New Order Received",
      `You have received a new customer order #${orderId}. Please review the order details.${itemSummary}`,
      `order:${orderId}:supplier-created:${supplier.supplier_id}`,
      "order",
      orderId
    );
  }
});

orderEvents.on("order:cancellationRequested", ({ db, requestId, orderId }) => {
  notifyUsers(db, adminIds(db), "Cancellation request", `Order #${orderId} has a cancellation request to review.`, `cancellation:${requestId}:requested`, "order", orderId);
});

orderEvents.on("order:cancellationDecision", ({ db, requestId, orderId, decision, reason, previousDeliveryId }) => {
  const participants = orderParticipants(db, orderId);
  participants.push(previousDeliveryId);
  const title = decision === "approved" ? "Cancellation approved" : "Cancellation rejected";
  const result = decision === "approved" ? "was cancelled" : "will continue";
  notifyUsers(db, participants, title, `Order #${orderId} ${result}. Reason: ${reason}.`, `cancellation:${requestId}:decision:${decision}`, "order", orderId);
});

orderEvents.on("payment:verificationRequested", ({ db, requestId, orderId }) => {
  notifyUsers(db, adminIds(db), "Payment verification requested", `Order #${orderId} has payment proof waiting for review.`, `payment-verification:${requestId}:requested`, "order", orderId);
});

orderEvents.on("payment:statusChanged", ({ db, paymentId, orderId, customerId, status, historyId }) => {
  const title = status === "paid" ? "Payment verified" : status === "refunded" ? "Refund processed" : "Payment verification update";
  const details = status === "paid" ? "was verified as paid" : status === "refunded" ? "was refunded" : `status is now ${status}`;
  notifyUsers(db, [customerId, ...adminIds(db)], title, `Payment for Order #${orderId} ${details}.`, `payment:${paymentId}:history:${historyId}`, "order", orderId);
});

export function recordStatusHistory(db, { orderId, previousStatus, newStatus, user, remarks = null }) {
  db.prepare(`
    INSERT INTO order_status_history (order_id,previous_status,new_status,updated_by_id,updated_by_role,remarks)
    VALUES (?,?,?,?,?,?)
  `).run(orderId, previousStatus ?? null, newStatus, user?.id ?? null, user?.role || "system", remarks);
}

export function recordPaymentHistory(db, { paymentId, previousStatus, newStatus, user, source, remarks = null }) {
  const result = db.prepare(`
    INSERT INTO payment_status_history (payment_id,previous_status,new_status,changed_by_id,changed_by_role,source,remarks)
    VALUES (?,?,?,?,?,?,?)
  `).run(paymentId, previousStatus ?? null, newStatus, user?.id ?? null, user?.role || "system", source, remarks);
  return Number(result.lastInsertRowid);
}
