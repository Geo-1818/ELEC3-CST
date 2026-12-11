import { badRequest, forbidden, notFound } from "../utils/errors.js";

export function validateOrderItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw badRequest("At least one order item is required");
  const seen = new Set();
  for (const item of items) {
    if (!Number.isInteger(item.productId) || item.productId <= 0) throw badRequest("Valid productId is required");
    if (!Number.isInteger(item.quantity) || item.quantity < 1) throw badRequest("Quantity must be a positive integer");
    if (seen.has(item.productId)) throw badRequest("Duplicate products are not allowed");
    seen.add(item.productId);
  }
  return items;
}

export function calculateOrderTotals(items, deliveryFee = 0) {
  // Pure synchronous calculation: no database, network, or filesystem side effects.
  if (!Array.isArray(items)) throw badRequest("Order items must be an array");
  const subtotal = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const fee = Math.max(0, Number(deliveryFee) || 0);
  return {
    subtotal: Math.round(subtotal * 100) / 100,
    deliveryFee: fee,
    total: Math.round((subtotal + fee) * 100) / 100
  };
}

export function transitionOrder(currentStatus, nextStatus) {
  const allowed = {
    pending: ["confirmed", "rejected", "cancelled"],
    confirmed: ["preparing", "cancelled"],
    preparing: ["ready", "cancelled"],
    ready: ["assigned", "cancelled"],
    assigned: ["in_transit", "cancelled"],
    in_transit: ["awaiting_receipt_confirmation", "cancelled"],
    awaiting_receipt_confirmation: ["delivered", "cancelled"],
    delivered: [],
    rejected: [],
    cancelled: []
  };
  if (!allowed[currentStatus]?.includes(nextStatus)) {
    throw badRequest(`Cannot change order status from ${currentStatus} to ${nextStatus}`);
  }
  return nextStatus;
}
