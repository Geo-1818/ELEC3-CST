import { badRequest, forbidden, notFound } from "../utils/errors.js";

export { calculateOrderTotals } from "../utils/orderCalculations.js";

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

export function transitionOrder(currentStatus, nextStatus) {
  const allowed = {
    pending: ["confirmed", "rejected", "cancelled"],
    confirmed: ["preparing", "cancelled"],
    preparing: ["ready", "cancelled"],
    ready: ["assigned", "cancelled"],
    assigned: ["in_transit", "cancelled"],
    in_transit: ["delivered", "cancelled"],
    delivered: [],
    rejected: [],
    cancelled: []
  };
  if (!allowed[currentStatus]?.includes(nextStatus)) {
    throw badRequest(`Cannot change order status from ${currentStatus} to ${nextStatus}`);
  }
  return nextStatus;
}
