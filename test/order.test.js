import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { calculateOrderTotals, validateOrderItems, transitionOrder } from "../src/services/orderService.js";

describe("calculateOrderTotals", () => {
  test("calculates positive subtotal and total", () => {
    assert.deepEqual(calculateOrderTotals([{ quantity: 2, unitPrice: 150 }, { quantity: 1, unitPrice: 80 }], 50), { subtotal: 380, deliveryFee: 50, total: 430 });
  });
  test("rejects a non-array item collection", () => {
    assert.throws(() => calculateOrderTotals(null, 0), /array/);
  });
  test("treats missing fee as zero at the boundary", () => {
    assert.deepEqual(calculateOrderTotals([{ quantity: 1, unitPrice: 100 }], 0), { subtotal: 100, deliveryFee: 0, total: 100 });
  });
  test("clamps a negative delivery fee to zero", () => {
    assert.deepEqual(calculateOrderTotals([{ quantity: 1, unitPrice: 100 }], -25), { subtotal: 100, deliveryFee: 0, total: 100 });
  });
});

describe("validateOrderItems", () => {
  test("accepts valid items", () => assert.deepEqual(validateOrderItems([{ productId: 1, quantity: 2 }]), [{ productId: 1, quantity: 2 }]));
  test("rejects empty items", () => assert.throws(() => validateOrderItems([]), /required/));
  test("rejects zero quantity", () => assert.throws(() => validateOrderItems([{ productId: 1, quantity: 0 }]), /positive/));
  test("accepts quantity exactly one", () => assert.deepEqual(validateOrderItems([{ productId: 1, quantity: 1 }]), [{ productId: 1, quantity: 1 }]));
  test("rejects duplicate product IDs", () => assert.throws(() => validateOrderItems([{ productId: 1, quantity: 1 }, { productId: 1, quantity: 2 }]), /Duplicate/));
});

describe("transitionOrder", () => {
  test("allows pending to confirmed", () => assert.equal(transitionOrder("pending", "confirmed"), "confirmed"));
  test("rejects illegal transition", () => assert.throws(() => transitionOrder("delivered", "cancelled"), /Cannot change/));
  test("requires receipt confirmation before delivered", () => {
    assert.equal(transitionOrder("in_transit", "awaiting_receipt_confirmation"), "awaiting_receipt_confirmation");
    assert.equal(transitionOrder("awaiting_receipt_confirmation", "delivered"), "delivered");
    assert.throws(() => transitionOrder("in_transit", "delivered"), /Cannot change/);
  });
});
