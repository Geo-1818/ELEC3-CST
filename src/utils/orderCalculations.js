import { badRequest } from "./errors.js";

// Pure synchronous calculation: no database, network, or filesystem side effects.
export function calculateOrderTotals(items, deliveryFee = 0) {
  if (!Array.isArray(items)) throw badRequest("Order items must be an array");
  const subtotal = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const fee = Math.max(0, Number(deliveryFee) || 0);
  return {
    subtotal: Math.round(subtotal * 100) / 100,
    deliveryFee: fee,
    total: Math.round((subtotal + fee) * 100) / 100
  };
}
